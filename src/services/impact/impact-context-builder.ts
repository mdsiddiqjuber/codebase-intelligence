import type {
  RetrievalInput,
  RetrievalResult,
} from "../rag/types";
import type {
  RetrieverDeps,
} from "../rag/retriever";
import type { CitationSource, ContextBuildResult } from "../rag/types";
import type {
  AffectedFileRecord,
  ImpactAnalysisResult,
  ImpactRecord,
  ImpactTruncationReason,
} from "./impact-analyzer";

const DEFAULT_MAX_CONTEXT_CHARS = 18_000;
const GRAPH_CONTEXT_SHARE = 0.6;
const MAX_RETRIEVAL_QUERIES = 8;
const RETRIEVAL_TOP_K = 3;
const RETRIEVAL_CONCURRENCY = 2;

export interface ImpactContextBuilderOptions {
  maxContextChars?: number;
}

export interface ImpactExplanationContext {
  analysis: ImpactAnalysisResult;
  /** Exact graph records included in graphEvidence; excluded records are not prompt-visible. */
  graphEvidenceRecords: ImpactGraphEvidence;
  graphEvidence: string;
  retrievedContext: ContextBuildResult;
  /** Complete formatted blocks retained so the prompt builder can drop whole chunks safely. */
  retrievedSourceBlocks: Array<{ source: CitationSource; content: string }>;
  maxSerializedChars: number;
  coverage: ImpactContextCoverage;
  truncationReasons: ImpactContextTruncationReason[];
  limitations: string[];
}

export type ImpactContextTruncationReasonCode =
  | "graph-context-records-omitted"
  | "retrieval-query-limit-reached"
  | "source-context-budget-reached"
  | "module-impact-evidence-excluded"
  | "serialized-prompt-budget-reached";

export interface ImpactContextTruncationReason {
  code: ImpactContextTruncationReasonCode;
  description: string;
  count?: number;
  limit?: number;
}

export interface ImpactContextCoverage {
  omittedGraphSymbolIds: string[];
  omittedGraphModuleFilePaths: string[];
  omittedAffectedFilePaths: string[];
  unretrievedSymbolIds: string[];
  unretrievedModuleFilePaths: string[];
  unretrievedAffectedFilePaths: string[];
  omittedRetrievedCodeChunks: Array<{
    filePath: string;
    startLine: number;
    endLine: number;
  }>;
}

export interface ImpactContextBuilderDeps {
  retrieve?: (
    input: RetrievalInput,
    deps?: RetrieverDeps
  ) => Promise<RetrievalResult>;
  buildCodeContext?: typeof import("../rag/context-builder").buildContext;
}

export interface ImpactGraphEvidence {
  target: ImpactAnalysisResult["target"];
  directImpacts: ImpactRecord[];
  indirectImpacts: ImpactRecord[];
  potentialModuleImpacts: ImpactRecord[];
  affectedFiles: AffectedFileRecord[];
  /** True when context budgets omit graph records; distinct from traversal coverage. */
  contextTruncated: boolean;
  isTruncated: boolean;
  truncationReasons: ImpactTruncationReason[];
  limitations: string[];
}

export async function buildImpactExplanationContext(
  analysis: ImpactAnalysisResult,
  options: ImpactContextBuilderOptions = {},
  deps: ImpactContextBuilderDeps = {}
): Promise<ImpactExplanationContext> {
  const maxContextChars = options.maxContextChars ?? DEFAULT_MAX_CONTEXT_CHARS;
  if (!Number.isInteger(maxContextChars) || maxContextChars < 1_024) {
    throw new RangeError("maxContextChars must be an integer of at least 1024");
  }

  const limitations = new Set(analysis.limitations);
  const truncationReasons: ImpactContextTruncationReason[] = [];
  const graphBudget = Math.floor(maxContextChars * GRAPH_CONTEXT_SHARE);
  const graph = buildBoundedGraphEvidence(analysis, graphBudget);
  if (graph.omittedCount > 0) {
    limitations.add(
      `${graph.omittedCount} graph impact record(s) were omitted from the model context to stay within its size limit.`
    );
    addContextTruncationReason(truncationReasons, {
      code: "graph-context-records-omitted",
      description: `${graph.omittedCount} graph impact record(s) were omitted from the AI model context due to its size budget.`,
      count: graph.omittedCount,
      limit: graphBudget,
    });
  }

  const retrievalQueries = buildRetrievalQueries(analysis);
  const retrievalOmissions = retrievalQueries.omittedTargets;
  const omittedRetrievalCount = Object.values(retrievalOmissions).reduce(
    (sum, records) => sum + records.length,
    0
  );
  if (omittedRetrievalCount > 0) {
    limitations.add(
      `${omittedRetrievalCount} impacted symbol or file record(s) were not individually retrieved because of the query limit.`
    );
    addContextTruncationReason(truncationReasons, {
      code: "retrieval-query-limit-reached",
      description: `${omittedRetrievalCount} impacted symbol or file record(s) were not individually retrieved because of the query limit.`,
      count: omittedRetrievalCount,
      limit: MAX_RETRIEVAL_QUERIES,
    });
  }

  const retrieve = deps.retrieve ?? loadRetriever;
  const retrievalResults = await retrieveInBoundedBatches(
    retrievalQueries.queries,
    analysis,
    retrieve
  );
  const retrievedSources = retrievalResults.flatMap((result) => result.sources);
  const retrieval = {
    repositoryId: analysis.repositoryId,
    query: `Impact explanation for ${analysis.target.symbol.name}`,
    sources: retrievedSources,
  };
  const graphEvidence = JSON.stringify(graph.evidence);
  const separatorLength = graphEvidence.length > 0 && retrievedSources.length > 0 ? 2 : 0;
  const remainingCodeBudget = Math.max(
    1,
    maxContextChars - graphEvidence.length - separatorLength
  );
  const buildCodeContext = deps.buildCodeContext ??
    (await import("../rag/context-builder")).buildContext;
  const retrievedContext = buildCodeContext({
    retrieval,
    options: { maxContextChars: remainingCodeBudget },
  });
  const omittedSourceCount = countUniqueSources(retrievedSources) - retrievedContext.sources.length;
  if (omittedSourceCount > 0) {
    limitations.add(
      "Some retrieved code chunks were omitted to fit the overall context character budget."
    );
    addContextTruncationReason(truncationReasons, {
      code: "source-context-budget-reached",
      description: `${omittedSourceCount} retrieved code chunk(s) were omitted to fit the source-context character budget.`,
      count: omittedSourceCount,
      limit: maxContextChars,
    });
  }
  if (retrievedContext.sources.length === 0) {
    limitations.add(
      "No relevant source-code chunks were retrieved; impact relationships are limited to structural graph evidence."
    );
  }

  const originalSourcesByKey = new Map<string, RetrievalResult["sources"]>();
  for (const candidate of retrievedSources) {
    const key = sourceKey(candidate);
    const matches = originalSourcesByKey.get(key) ?? [];
    matches.push(candidate);
    originalSourcesByKey.set(key, matches);
  }
  const retrievedSourceBlocks = retrievedContext.sources.map((source, index) => {
    const matches = originalSourcesByKey.get(citationSourceKey(source));
    const original = matches?.shift();
    if (!original) throw new Error("Retrieved source metadata could not be mapped to its code chunk");
    const single = buildCodeContext({
      retrieval: { ...retrieval, sources: [original] },
      options: { maxContextChars },
    });
    const content = renumberSourceBlock(single.context, index + 1);
    return { source, content };
  });

  const coverage: ImpactContextCoverage = {
    omittedGraphSymbolIds: [
      ...graph.omittedDirect.map((record) => record.node.id),
      ...graph.omittedIndirect.map((record) => record.node.id),
    ],
    omittedGraphModuleFilePaths: graph.omittedModules.map((record) => record.node.filePath),
    omittedAffectedFilePaths: graph.omittedFiles.map((record) => record.filePath),
    unretrievedSymbolIds: retrievalOmissions.symbolIds,
    unretrievedModuleFilePaths: retrievalOmissions.moduleFilePaths,
    unretrievedAffectedFilePaths: retrievalOmissions.affectedFilePaths,
    omittedRetrievedCodeChunks: [],
  };

  return {
    analysis,
    graphEvidenceRecords: graph.evidence,
    graphEvidence: JSON.stringify(graph.evidence),
    retrievedContext,
    retrievedSourceBlocks,
    maxSerializedChars: maxContextChars,
    coverage,
    truncationReasons,
    limitations: Array.from(limitations),
  };
}

function renumberSourceBlock(block: string, index: number): string {
  const opening = "[Source 1]";
  const closing = "[End Source 1]";
  if (!block.startsWith(opening) || !block.endsWith(closing)) {
    throw new Error("Unable to preserve retrieved source block boundaries");
  }
  return `[Source ${index}]${block.slice(opening.length, -closing.length)}[End Source ${index}]`;
}

function citationSourceKey(source: CitationSource): string {
  return JSON.stringify([
    source.filePath,
    source.startLine,
    source.endLine,
    source.symbolName,
    source.symbolType,
  ]);
}

function sourceKey(source: RetrievalResult["sources"][number]): string {
  return JSON.stringify([
    source.filePath,
    source.startLine,
    source.endLine,
    source.symbolName,
    source.symbolType,
  ]);
}

function countUniqueSources(sources: RetrievalResult["sources"]): number {
  return new Set(sources.map((source) => JSON.stringify([
    source.repositoryId,
    source.filePath,
    source.language,
    source.symbolName,
    source.symbolType,
    source.content,
    source.startLine,
    source.endLine,
  ]))).size;
}

function buildBoundedGraphEvidence(
  analysis: ImpactAnalysisResult,
  budget: number
): {
  evidence: ImpactGraphEvidence;
  omittedCount: number;
  omittedDirect: ImpactRecord[];
  omittedIndirect: ImpactRecord[];
  omittedModules: ImpactRecord[];
  omittedFiles: AffectedFileRecord[];
} {
  const evidence: ImpactGraphEvidence = {
    target: analysis.target,
    directImpacts: [],
    indirectImpacts: [],
    potentialModuleImpacts: [],
    affectedFiles: [],
    contextTruncated: false,
    isTruncated: analysis.isTruncated,
    truncationReasons: analysis.truncationReasons ?? [],
    limitations: analysis.limitations,
  };
  if (JSON.stringify(evidence).length > budget) {
    throw new RangeError("maxContextChars is too small for target graph evidence");
  }

  const omittedDirect = appendWithinBudget(analysis.directImpacts, evidence.directImpacts, evidence, budget);
  const omittedIndirect = appendWithinBudget(analysis.indirectImpacts, evidence.indirectImpacts, evidence, budget);
  const omittedModules = appendWithinBudget(
    analysis.potentialModuleImpacts,
    evidence.potentialModuleImpacts,
    evidence,
    budget
  );
  const omittedFiles = appendWithinBudget(analysis.affectedFiles, evidence.affectedFiles, evidence, budget);
  const omittedCount = omittedDirect.length + omittedIndirect.length + omittedModules.length + omittedFiles.length;
  if (omittedCount > 0) evidence.contextTruncated = true;
  return { evidence, omittedCount, omittedDirect, omittedIndirect, omittedModules, omittedFiles };
}

function addContextTruncationReason(
  reasons: ImpactContextTruncationReason[],
  reason: ImpactContextTruncationReason
): void {
  if (!reasons.some((existing) => existing.code === reason.code)) reasons.push(reason);
}

function appendWithinBudget<T>(
  source: readonly T[],
  destination: T[],
  evidence: ImpactGraphEvidence,
  budget: number
): T[] {
  const omitted: T[] = [];
  for (const record of source) {
    destination.push(record);
    if (JSON.stringify(evidence).length > budget) {
      destination.pop();
      omitted.push(record);
    }
  }
  return omitted;
}

function buildRetrievalQueries(analysis: ImpactAnalysisResult): {
  queries: string[];
  omittedTargets: { symbolIds: string[]; moduleFilePaths: string[]; affectedFilePaths: string[] };
} {
  const makeTarget = (
    queryTarget: { name: string; filePath: string },
    category: "target" | "direct" | "indirect" | "module" | "affected",
    id: string
  ) => ({
    query: `${queryTarget.name} ${queryTarget.filePath}`.trim(),
    category,
    id,
    filePath: queryTarget.filePath,
  });
  const targetCandidates = [makeTarget(analysis.target.symbol, "target", analysis.target.symbol.id)];
  const directCandidates = analysis.directImpacts.map((impact) =>
    makeTarget(impact.node, "direct", impact.node.id)
  );
  const indirectCandidates = analysis.indirectImpacts.map((impact) =>
    makeTarget(impact.node, "indirect", impact.node.id)
  );
  const affectedCandidates = analysis.affectedFiles.map((file) => makeTarget({
      name: file.file?.name ?? file.filePath,
      filePath: file.filePath,
    }, "affected", file.filePath));
  const moduleCandidates = analysis.potentialModuleImpacts.map((impact) =>
    makeTarget(impact.node, "module", impact.node.id)
  );
  const buckets = [directCandidates, indirectCandidates, moduleCandidates, affectedCandidates];
  const selected = new Map<string, ReturnType<typeof makeTarget>>();
  const add = (candidate: ReturnType<typeof makeTarget>) => {
    const query = candidate.query;
    if (!query) return;
    const key = query.toLocaleLowerCase();
    if (!selected.has(key) && selected.size >= MAX_RETRIEVAL_QUERIES) return;
    if (!selected.has(key)) selected.set(key, candidate);
  };
  for (const candidate of targetCandidates) add(candidate);
  for (const bucket of buckets.slice(0, 3)) {
    if (bucket[0]) add(bucket[0]);
  }
  let changed = true;
  while (selected.size < MAX_RETRIEVAL_QUERIES && changed) {
    changed = false;
    for (const bucket of buckets) {
      const candidate = bucket.find((item) => !selected.has(item.query.toLocaleLowerCase()));
      if (!candidate) continue;
      add(candidate);
      changed = true;
      if (selected.size >= MAX_RETRIEVAL_QUERIES) break;
    }
  }
  const selectedKeys = new Set(selected.keys());
  const individuallySelected = new Set(Array.from(selected.values(), (candidate) =>
    `${candidate.category}:${candidate.id}`
  ));
  const omittedTargets = [
    ...directCandidates,
    ...indirectCandidates,
    ...moduleCandidates,
    ...affectedCandidates,
  ].filter((candidate) =>
    !individuallySelected.has(`${candidate.category}:${candidate.id}`) ||
    !selectedKeys.has(candidate.query.toLocaleLowerCase())
  );
  const symbolIds = Array.from(new Set(omittedTargets
    .filter((target) => target.category === "direct" || target.category === "indirect")
    .map((target) => target.id)));
  const moduleFilePaths = Array.from(new Set(omittedTargets
    .filter((target) => target.category === "module")
    .map((target) => target.filePath)));
  const affectedFilePaths = Array.from(new Set(omittedTargets
    .filter((target) => target.category === "affected")
    .map((target) => target.filePath)));
  return {
    queries: Array.from(selected.values(), (candidate) => candidate.query),
    omittedTargets: { symbolIds, moduleFilePaths, affectedFilePaths },
  };
}

async function retrieveInBoundedBatches(
  queries: string[],
  analysis: ImpactAnalysisResult,
  retrieve: ImpactContextBuilderDeps["retrieve"]
): Promise<RetrievalResult[]> {
  if (!retrieve || queries.length === 0) return [];
  const results: RetrievalResult[] = [];
  for (let index = 0; index < queries.length; index += RETRIEVAL_CONCURRENCY) {
    const batch = queries.slice(index, index + RETRIEVAL_CONCURRENCY);
    const batchResults = await Promise.all(
      batch.map((question) => retrieve(
        {
          repositoryId: analysis.repositoryId,
          question,
          options: { topK: RETRIEVAL_TOP_K },
        },
        { getActiveGeneration: async () => analysis.generationId }
      ))
    );
    results.push(...batchResults);
  }
  return results;
}

async function loadRetriever(
  input: RetrievalInput,
  deps?: RetrieverDeps
): Promise<RetrievalResult> {
  const { retrieveRelevantCode } = await import("../rag/retriever");
  return retrieveRelevantCode(input, deps);
}
