import type { CitationSource } from "../rag/types";
import type {
  ImpactAnalysisOptions,
  ImpactAnalysisResult,
  ImpactEvidenceStep,
  ImpactRecord,
  ImpactTruncationReason,
} from "./impact-analyzer";
import type {
  ImpactContextCoverage,
  ImpactContextTruncationReason,
  ImpactExplanationContext,
  ImpactGraphEvidence,
} from "./impact-context-builder";

const MAX_MODEL_OUTPUT_CHARS = 50_000;
const MAX_EXPLANATION_CHARS = 3_000;
export const MAX_IMPACT_EXPLAIN_REQUEST_BYTES = 4_096;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ImpactExplanationInput extends ImpactAnalysisOptions {
  repositoryId: string;
  symbolId: string;
}

export interface ExplainedSymbolImpact {
  node: ImpactRecord["node"];
  depth: number;
  classification: "direct" | "indirect";
  evidencePaths: ImpactEvidenceStep[][];
  explanation: string;
  evidenceType: "structural-graph";
  includedInModelContext: boolean;
}

export interface ExplainedModuleImpact {
  node: ImpactRecord["node"];
  depth: number;
  classification: "potential-module";
  evidencePaths: ImpactEvidenceStep[][];
  explanation: string;
  evidenceType: "structural-graph";
  includedInModelContext: boolean;
}

export interface InferredConsequence {
  explanation: string;
  relatedNodeIds: string[];
  sourceIndexes: number[];
}

export interface ImpactExplanationResult {
  target: ImpactAnalysisResult["target"];
  impactSummary: string;
  confirmedImpacts: ExplainedSymbolImpact[];
  inferredConsequences: InferredConsequence[];
  potentialModuleImpacts: ExplainedModuleImpact[];
  affectedFiles: ImpactAnalysisResult["affectedFiles"];
  suggestedTests: Array<{
    suggestion: string;
    relatedNodeIds: string[];
    sourceIndexes: number[];
  }>;
  limitations: string[];
  sources: CitationSource[];
  coverage: ImpactContextCoverage;
  graphTruncationReasons: ImpactTruncationReason[];
  contextTruncationReasons: ImpactContextTruncationReason[];
  isTruncated: boolean;
}

export interface ImpactExplanationDeps {
  analyze?: typeof import("./impact-analyzer").analyzeRepositoryImpact;
  buildContext?: typeof import("./impact-context-builder").buildImpactExplanationContext;
  generate?: typeof import("../llm/llm-orchestrator").generateWithFallback;
  buildPrompt?: typeof import("./impact-prompt-builder").buildImpactPrompt;
  validateCitations?: (
    answer: string,
    sources: readonly CitationSource[]
  ) => string | null;
}

export class ImpactExplanationOutputError extends Error {
  constructor() {
    super("Impact explanation provider returned malformed structured output");
    this.name = "ImpactExplanationOutputError";
  }
}

export class ImpactExplainRequestError extends Error {
  readonly status: 400 | 413;

  constructor(
    message: string,
    status: 400 | 413
  ) {
    super(message);
    this.name = "ImpactExplainRequestError";
    this.status = status;
  }
}

export async function parseImpactExplainRequest(request: Request): Promise<{
  symbolId: string;
  maxDepth?: number;
  limit?: number;
}> {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_IMPACT_EXPLAIN_REQUEST_BYTES) {
    throw new ImpactExplainRequestError("Request body is too large", 413);
  }

  const reader = request.body?.getReader();
  if (!reader) throw new ImpactExplainRequestError("Request body must be valid JSON", 400);
  const decoder = new TextDecoder();
  let bodyText = "";
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > MAX_IMPACT_EXPLAIN_REQUEST_BYTES) {
        try {
          await reader.cancel();
        } catch {
          // Enforce the size limit even if the client disconnects while cancelling.
        }
        throw new ImpactExplainRequestError("Request body is too large", 413);
      }
      bodyText += decoder.decode(value, { stream: true });
    }
    bodyText += decoder.decode();
  } catch (error) {
    if (error instanceof ImpactExplainRequestError) throw error;
    throw new ImpactExplainRequestError("Request body must be valid JSON", 400);
  }

  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    throw new ImpactExplainRequestError("Request body must be valid JSON", 400);
  }
  if (!isRecord(body)) {
    throw new ImpactExplainRequestError("Request body must be a JSON object", 400);
  }
  const allowed = new Set(["symbolId", "maxDepth", "limit"]);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    throw new ImpactExplainRequestError("Request contains unexpected fields", 400);
  }
  if (typeof body.symbolId !== "string" || !UUID_PATTERN.test(body.symbolId.trim())) {
    throw new ImpactExplainRequestError("A valid symbolId is required", 400);
  }
  if (body.maxDepth !== undefined && typeof body.maxDepth !== "number") {
    throw new ImpactExplainRequestError("maxDepth must be an integer between 1 and 5", 400);
  }
  if (body.limit !== undefined && typeof body.limit !== "number") {
    throw new ImpactExplainRequestError("limit must be an integer between 1 and 200", 400);
  }
  return {
    symbolId: body.symbolId.trim(),
    ...(body.maxDepth !== undefined ? { maxDepth: body.maxDepth } : {}),
    ...(body.limit !== undefined ? { limit: body.limit } : {}),
  };
}

interface GeneratedImpactNarrative {
  inferredConsequences: Array<{ explanation: string; relatedNodeIds: string[] }>;
  suggestedTests: Array<{ suggestion: string; relatedNodeIds: string[] }>;
}

interface ValidatedImpactNarrative {
  inferredConsequences: Array<{
    explanation: string;
    relatedNodeIds: string[];
    sourceIndexes: number[];
  }>;
  suggestedTests: Array<{
    suggestion: string;
    relatedNodeIds: string[];
    sourceIndexes: number[];
  }>;
}

export async function explainRepositoryImpact(
  input: ImpactExplanationInput,
  deps: ImpactExplanationDeps = {}
): Promise<ImpactExplanationResult | null> {
  const analyze = deps.analyze ??
    (await import("./impact-analyzer")).analyzeRepositoryImpact;
  const analysis = await analyze(input.repositoryId, input.symbolId, {
    maxDepth: input.maxDepth,
    limit: input.limit,
  });
  if (!analysis) return null;

  const buildContext = deps.buildContext ??
    (await import("./impact-context-builder")).buildImpactExplanationContext;
  const context = await buildContext(analysis);
  const buildPrompt = deps.buildPrompt ??
    (await import("./impact-prompt-builder")).buildImpactPrompt;
  const prompt = buildPrompt(context);

  // Graph relationships are deterministic facts; no source citation is needed for them.
  // Without code chunks, skip generation so no unsupported behavioral narrative is returned.
  if (prompt.context.retrievedContext.sources.length === 0) {
    return buildGraphOnlyResult(analysis, prompt.context, "No code-backed explanation was generated because no source chunks were retrieved.");
  }

  const generate = deps.generate ??
    (await import("../llm/llm-orchestrator")).generateWithFallback;
  const rawOutput = await generate(prompt.messages);
  const narrative = parseGeneratedNarrative(rawOutput, prompt.context.graphEvidenceRecords);
  const validateCitations = deps.validateCitations ??
    (await import("../rag/answer-from-context")).validateCitationReferences;
  const validated = validateNarrativeCitations(
    narrative,
    prompt.context,
    validateCitations
  );
  if (!validated) {
    return buildGraphOnlyResult(
      analysis,
      prompt.context,
      "Code-based narrative was omitted because citations were missing, invalid, or unrelated to the cited graph symbols."
    );
  }

  return buildResult(analysis, prompt.context, validated);
}

export function parseGeneratedNarrative(
  rawOutput: string,
  graph: ImpactGraphEvidence
): GeneratedImpactNarrative {
  if (rawOutput.length > MAX_MODEL_OUTPUT_CHARS) throw new ImpactExplanationOutputError();
  let value: unknown;
  try {
    value = JSON.parse(rawOutput);
  } catch {
    throw new ImpactExplanationOutputError();
  }
  if (!isRecord(value)) throw new ImpactExplanationOutputError();
  requireExactKeys(value, ["inferredConsequences", "suggestedTests"]);

  const knownSymbols = getGraphSymbols(graph);
  const inferredConsequences = readRecordArray(value.inferredConsequences, 30).map((item) => {
    requireExactKeys(item, ["explanation", "relatedNodeIds"]);
    const relatedNodeIds = readRelatedNodeIds(item.relatedNodeIds, knownSymbols);
    return { explanation: readText(item.explanation), relatedNodeIds };
  });
  const suggestedTests = readRecordArray(value.suggestedTests, 20).map((item) => {
    requireExactKeys(item, ["suggestion", "relatedNodeIds"]);
    const relatedNodeIds = readRelatedNodeIds(item.relatedNodeIds, knownSymbols);
    return { suggestion: readText(item.suggestion), relatedNodeIds };
  });
  return {
    inferredConsequences: deduplicateNarratives(inferredConsequences),
    suggestedTests: deduplicateTestSuggestions(suggestedTests),
  };
}

function validateNarrativeCitations(
  narrative: GeneratedImpactNarrative,
  context: ImpactExplanationContext,
  citationValidator: NonNullable<ImpactExplanationDeps["validateCitations"]>
): ValidatedImpactNarrative | null {
  const graphSymbols = getGraphSymbols(context.graphEvidenceRecords);
  const targetPath = context.graphEvidenceRecords.target.symbol.filePath;
  const validate = (
    text: string,
    relatedNodeIds: string[]
  ): { text: string; sourceIndexes: number[] } | null => {
    const normalized = citationValidator(text, context.retrievedContext.sources);
    if (normalized === null) return null;
    const sourceIndexes = getCitationIndexes(normalized);
    if (sourceIndexes.length === 0) return null;
    const relevantPaths = new Set([
      targetPath,
      ...relatedNodeIds.map((id) => graphSymbols.get(id)?.filePath).filter(isString),
    ]);
    const allSourcesAreRelevant = sourceIndexes.every((index) => {
      const source = context.retrievedContext.sources.find((candidate) => candidate.index === index);
      return source !== undefined && relevantPaths.has(source.filePath);
    });
    return allSourcesAreRelevant ? { text: normalized, sourceIndexes } : null;
  };

  const inferredConsequences = narrative.inferredConsequences.map((item) => {
    const result = validate(item.explanation, item.relatedNodeIds);
    return result ? { ...item, explanation: result.text, sourceIndexes: result.sourceIndexes } : null;
  });
  const suggestedTests = narrative.suggestedTests.map((item) => {
    const result = validate(item.suggestion, item.relatedNodeIds);
    return result ? { ...item, suggestion: result.text, sourceIndexes: result.sourceIndexes } : null;
  });
  if (
    inferredConsequences.some((item) => item === null) ||
    suggestedTests.some((item) => item === null)
  ) return null;
  return {
    inferredConsequences: inferredConsequences as ValidatedImpactNarrative["inferredConsequences"],
    suggestedTests: suggestedTests as ValidatedImpactNarrative["suggestedTests"],
  };
}

function buildResult(
  analysis: ImpactAnalysisResult,
  context: ImpactExplanationContext,
  narrative: GeneratedImpactNarrative | ValidatedImpactNarrative
): ImpactExplanationResult {
  const includedSymbolIds = new Set(getGraphSymbols(context.graphEvidenceRecords).keys());
  const includedModulePaths = new Set(
    context.graphEvidenceRecords.potentialModuleImpacts.map((impact) => impact.node.filePath)
  );
  const confirmedImpacts = [...analysis.directImpacts, ...analysis.indirectImpacts].map((impact) => ({
    node: impact.node,
    depth: impact.depth,
    classification: impact.classification as "direct" | "indirect",
    evidencePaths: impact.evidencePaths,
    explanation: describeSymbolGraphEvidence(impact),
    evidenceType: "structural-graph" as const,
    includedInModelContext: includedSymbolIds.has(impact.node.id),
  }));
  const potentialModuleImpacts = analysis.potentialModuleImpacts.map((impact) => ({
    node: impact.node,
    depth: impact.depth,
    classification: "potential-module" as const,
    evidencePaths: impact.evidencePaths,
    explanation: describeModuleImportEvidence(impact),
    evidenceType: "structural-graph" as const,
    includedInModelContext: includedModulePaths.has(impact.node.filePath),
  }));

  return {
    target: analysis.target,
    impactSummary: describeImpactCounts(analysis, context),
    confirmedImpacts,
    inferredConsequences: narrative.inferredConsequences.map((item) => ({
      explanation: item.explanation,
      relatedNodeIds: item.relatedNodeIds,
      sourceIndexes: "sourceIndexes" in item ? item.sourceIndexes : [],
    })),
    potentialModuleImpacts,
    affectedFiles: analysis.affectedFiles,
    suggestedTests: narrative.suggestedTests.map((item) => ({
      suggestion: item.suggestion,
      relatedNodeIds: item.relatedNodeIds,
      sourceIndexes: "sourceIndexes" in item ? item.sourceIndexes : [],
    })),
    limitations: Array.from(new Set([
      ...context.limitations,
      ...analysis.limitations,
    ])),
    sources: context.retrievedContext.sources,
    coverage: context.coverage,
    graphTruncationReasons: analysis.truncationReasons ?? [],
    contextTruncationReasons: context.truncationReasons ?? [],
    isTruncated: hasTruncation(analysis, context),
  };
}

function buildGraphOnlyResult(
  analysis: ImpactAnalysisResult,
  context: ImpactExplanationContext,
  reason: string
): ImpactExplanationResult {
  return {
    ...buildResult(analysis, context, { inferredConsequences: [], suggestedTests: [] }),
    limitations: Array.from(new Set([
      ...context.limitations,
      ...analysis.limitations,
      reason,
    ])),
  };
}

function describeImpactCounts(
  analysis: ImpactAnalysisResult,
  context: ImpactExplanationContext
): string {
  const parts = [
    `${analysis.directImpacts.length} direct symbol impact(s)`,
    `${analysis.indirectImpacts.length} indirect symbol impact(s)`,
    `${analysis.potentialModuleImpacts.length} potential module impact(s)`,
  ];
  const incomplete = hasTruncation(analysis, context)
    ? " Coverage is incomplete; absence from this result is not evidence of no additional impacts."
    : " These are static relationships and do not establish runtime failures.";
  return `Static analysis found ${parts.join(", ")}.${incomplete}`;
}

function describeSymbolGraphEvidence(impact: ImpactRecord): string {
  const edges = impact.evidencePaths.flat().map((step) =>
    `${step.source.name} --${step.relationshipType}--> ${step.destination.name} (${step.sourceFilePath}:${step.startLine}-${step.endLine})`
  );
  const uniqueEdges = Array.from(new Set(edges));
  return `Structural graph evidence (${impact.classification}, depth ${impact.depth}): ${uniqueEdges.join("; ") || "dependency edge recorded"}. This is a static relationship, not proof of runtime failure.`;
}

function describeModuleImportEvidence(impact: ImpactRecord): string {
  const destinations = Array.from(new Set(
    impact.evidencePaths.flat().map((step) => step.destination.filePath)
  ));
  return `This file imports ${destinations.join(", ") || "a related module"}. The graph establishes only an IMPORTS relationship, not use of an impacted symbol.`;
}

function getGraphSymbols(graph: ImpactGraphEvidence): Map<string, ImpactRecord["node"]> {
  return new Map([
    [graph.target.symbol.id, graph.target.symbol],
    ...graph.directImpacts.map((impact) => [impact.node.id, impact.node] as const),
    ...graph.indirectImpacts.map((impact) => [impact.node.id, impact.node] as const),
  ]);
}

function readRelatedNodeIds(
  value: unknown,
  knownSymbols: Map<string, ImpactRecord["node"]>
): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 30) {
    throw new ImpactExplanationOutputError();
  }
  const ids = value.map((id) => {
    if (typeof id !== "string" || !knownSymbols.has(id)) throw new ImpactExplanationOutputError();
    return id;
  });
  return Array.from(new Set(ids));
}

function deduplicateNarratives<T extends { explanation: string; relatedNodeIds: string[] }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${normalizeNarrative(item.explanation)}|${[...item.relatedNodeIds].sort().join(",")}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function deduplicateTestSuggestions<T extends { suggestion: string; relatedNodeIds: string[] }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${normalizeNarrative(item.suggestion)}|${[...item.relatedNodeIds].sort().join(",")}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function normalizeNarrative(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

function hasTruncation(analysis: ImpactAnalysisResult, context: ImpactExplanationContext): boolean {
  const coverage = context.coverage;
  return analysis.isTruncated ||
    (context.truncationReasons?.length ?? 0) > 0 ||
    Object.values(coverage).some((items) => items.length > 0);
}

function getCitationIndexes(text: string): number[] {
  return Array.from(new Set(
    Array.from(text.matchAll(/\[Source ([1-9]\d*)\]/g), (match) => Number(match[1]))
  ));
}

function readRecordArray(value: unknown, maxItems: number): Array<Record<string, unknown>> {
  if (!Array.isArray(value) || value.length > maxItems || value.some((item) => !isRecord(item))) {
    throw new ImpactExplanationOutputError();
  }
  return value as Array<Record<string, unknown>>;
}

function readText(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > MAX_EXPLANATION_CHARS) {
    throw new ImpactExplanationOutputError();
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: string | undefined): value is string {
  return typeof value === "string";
}

function requireExactKeys(value: Record<string, unknown>, expectedKeys: string[]): void {
  const expected = [...expectedKeys].sort();
  const actual = Object.keys(value).sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new ImpactExplanationOutputError();
  }
}
