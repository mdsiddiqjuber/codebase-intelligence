import type {
  PersistedStructuralNode,
  StructuralEdgeSummary,
  StructuralNodeSummary,
  StructuralRelationshipType,
} from "@/types/structural-graph";

const DEFAULT_MAX_DEPTH = 3;
const HARD_MAX_DEPTH = 5;
const DEFAULT_RESULT_LIMIT = 100;
const HARD_RESULT_LIMIT = 200;
const MAX_EDGE_ROWS = 5_000;
const EDGE_PAGE_SIZE = 500;
const EVIDENCE_PATHS_PER_IMPACT = 3;
const SYMBOL_DEPENDENCY_TYPES = ["CALLS", "REFERENCES"] as const;
type DependencyType = "CALLS" | "REFERENCES" | "IMPORTS";

const NODE_SELECT =
  "id, repository_id, generation_id, node_type, name, qualified_name, file_path, start_line, end_line, metadata";
const EDGE_SELECT =
  "id, repository_id, generation_id, relationship_type, source_node_id, target_node_id, source_file_path, start_line, end_line, metadata";

interface ImpactEdgeRow extends StructuralEdgeSummary {
  repositoryId: string;
  generationId: string;
}

interface ImpactEdgeDatabaseRow {
  id: string;
  repository_id: string;
  generation_id: string;
  relationship_type: StructuralRelationshipType;
  source_node_id: string;
  target_node_id: string;
  source_file_path: string;
  start_line: number;
  end_line: number;
  metadata: Record<string, unknown>;
}

export interface ImpactAnalysisOptions {
  maxDepth?: number;
  limit?: number;
}

export interface ImpactAnalysisSettings {
  maxDepth: number;
  limit: number;
}

export interface ImpactEvidenceStep {
  edgeId: string;
  relationshipType: DependencyType;
  source: StructuralNodeSummary;
  destination: StructuralNodeSummary;
  sourceFilePath: string;
  startLine: number;
  endLine: number;
}

export interface ImpactRecord {
  node: StructuralNodeSummary;
  depth: number;
  classification: "direct" | "indirect" | "potential-module";
  evidencePaths: ImpactEvidenceStep[][];
}

export interface AffectedFileRecord {
  filePath: string;
  file: StructuralNodeSummary | null;
  depth: number;
  classification: "direct" | "indirect";
  evidencePaths: ImpactEvidenceStep[][];
}

export interface ImpactAnalysisResult {
  repositoryId: string;
  generationId: string;
  maxDepth: number;
  resultLimit: number;
  target: {
    symbol: StructuralNodeSummary;
    containingFile: StructuralNodeSummary | null;
  };
  directImpacts: ImpactRecord[];
  indirectImpacts: ImpactRecord[];
  potentialModuleImpacts: ImpactRecord[];
  affectedFiles: AffectedFileRecord[];
  isTruncated: boolean;
  limitations: string[];
}

interface ImpactGraphSnapshot {
  repositoryId: string;
  generationId: string;
  targetSymbolId: string;
  nodes: PersistedStructuralNode[];
  edges: ImpactEdgeRow[];
  options?: ImpactAnalysisOptions;
  additionalLimitations?: string[];
}

interface TraversalOutput {
  result: ImpactAnalysisResult | null;
  frontierIds: string[];
}

export function normalizeImpactAnalysisOptions(
  options: ImpactAnalysisOptions = {}
): ImpactAnalysisSettings {
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const limit = options.limit ?? DEFAULT_RESULT_LIMIT;
  if (!Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > HARD_MAX_DEPTH) {
    throw new RangeError(`maxDepth must be an integer between 1 and ${HARD_MAX_DEPTH}`);
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > HARD_RESULT_LIMIT) {
    throw new RangeError(`limit must be an integer between 1 and ${HARD_RESULT_LIMIT}`);
  }
  return { maxDepth, limit };
}

/** Pure traversal entry point used by the service tests and the database-backed analyzer. */
export function analyzeImpactGraph(
  snapshot: ImpactGraphSnapshot
): ImpactAnalysisResult | null {
  return traverseImpactGraph(snapshot).result;
}

export async function analyzeRepositoryImpact(
  repositoryId: string,
  targetSymbolId: string,
  options: ImpactAnalysisOptions = {}
): Promise<ImpactAnalysisResult | null> {
  const { maxDepth, limit } = normalizeImpactAnalysisOptions(options);
  const { getActiveRepositoryGeneration } = await import(
    "@/services/repository/active-generation"
  );
  const generationId = await getActiveRepositoryGeneration(repositoryId);
  if (!generationId) return null;

  const supabase = await getSupabaseAdminClient();
  const { data: targetData, error: targetError } = await supabase
    .from("structural_nodes")
    .select(NODE_SELECT)
    .eq("repository_id", repositoryId)
    .eq("generation_id", generationId)
    .eq("id", targetSymbolId)
    .neq("node_type", "file")
    .maybeSingle();
  if (targetError) {
    throw new Error("Failed to query target impact symbol", { cause: targetError });
  }
  if (!targetData) return null;

  const target = targetData as unknown as PersistedStructuralNode;
  const nodes = new Map<string, PersistedStructuralNode>([[target.id, target]]);
  const edges = new Map<string, ImpactEdgeRow>();
  const limitations = new Set<string>();
  const targetFiles = await fetchFileNodes(
    repositoryId,
    generationId,
    [target.file_path]
  );
  for (const file of targetFiles) nodes.set(file.id, file);

  const queriedSymbolTargets = new Set<string>();
  let traversal = traverseImpactGraph({
    repositoryId,
    generationId,
    targetSymbolId,
    nodes: Array.from(nodes.values()),
    edges: [],
    options: { maxDepth: 1, limit },
  });

  let frontierIds = [targetSymbolId];
  for (let depth = 1; depth <= maxDepth && frontierIds.length > 0; depth += 1) {
    const frontier = frontierIds
      .map((id) => nodes.get(id))
      .filter((node): node is PersistedStructuralNode => Boolean(node));
    const symbolTargetIds = frontier
      .filter((node) => node.node_type !== "file")
      .map((node) => node.id);
    const fileNodeByPath = new Map(
      Array.from(nodes.values())
        .filter((node) => node.node_type === "file")
        .map((node) => [node.file_path, node])
    );
    const filePaths = Array.from(new Set(frontier.map((node) => node.file_path)))
      .filter((filePath) => !fileNodeByPath.has(filePath));
    const frontierFiles = await fetchFileNodes(repositoryId, generationId, filePaths);
    for (const file of frontierFiles) {
      nodes.set(file.id, file);
      fileNodeByPath.set(file.file_path, file);
    }
    const newSymbolTargetIds = symbolTargetIds.filter(
      (id) => !queriedSymbolTargets.has(id)
    );
    for (const id of newSymbolTargetIds) queriedSymbolTargets.add(id);

    const remainingEdgeBudget = MAX_EDGE_ROWS - edges.size;
    if (remainingEdgeBudget <= 0) {
      limitations.add(`Analysis stopped at the ${MAX_EDGE_ROWS} relationship evidence limit.`);
      break;
    }

    const incomingSymbolEdges = await fetchIncomingEdges(
      repositoryId,
      generationId,
      newSymbolTargetIds,
      ["CALLS", "REFERENCES"],
      remainingEdgeBudget
    );
    for (const edge of incomingSymbolEdges.edges) edges.set(edge.id, edge);
    if (incomingSymbolEdges.truncated) {
      limitations.add(`Analysis reached the ${MAX_EDGE_ROWS} relationship evidence limit.`);
    }

    const sourceIds = Array.from(new Set(incomingSymbolEdges.edges.map((edge) => edge.sourceNodeId)))
      .filter((id) => !nodes.has(id));
    const sourceNodes = await fetchNodesByIds(repositoryId, generationId, sourceIds);
    for (const node of sourceNodes) nodes.set(node.id, node);
    const knownSourceFilePaths = new Set(
      Array.from(nodes.values())
        .filter((node) => node.node_type === "file")
        .map((node) => node.file_path)
    );
    const sourceFiles = await fetchFileNodes(
      repositoryId,
      generationId,
      sourceNodes
        .filter((node) => node.node_type !== "file" && !knownSourceFilePaths.has(node.file_path))
        .map((node) => node.file_path)
    );
    for (const file of sourceFiles) nodes.set(file.id, file);

    traversal = traverseImpactGraph({
      repositoryId,
      generationId,
      targetSymbolId,
      nodes: Array.from(nodes.values()),
      edges: Array.from(edges.values()),
      options: { maxDepth: depth, limit },
      additionalLimitations: Array.from(limitations),
    });
    frontierIds = traversal.frontierIds;
    if (traversal.result?.isTruncated) break;
  }

  let finalTraversal = traverseImpactGraph({
    repositoryId,
    generationId,
    targetSymbolId,
    nodes: Array.from(nodes.values()),
    edges: Array.from(edges.values()),
    options: { maxDepth, limit },
    additionalLimitations: Array.from(limitations),
  });
  if (!finalTraversal.result) return null;

  // Module imports are evidence about file dependencies only. Query them after
  // symbol traversal so importer files can never become symbol BFS nodes.
  const symbolImpacts = [
    ...finalTraversal.result.directImpacts,
    ...finalTraversal.result.indirectImpacts,
  ];
  const relevantFilePaths = new Set([
    target.file_path,
    ...symbolImpacts.map((impact) => impact.node.filePath),
  ]);
  const fileIds = Array.from(nodes.values())
    .filter((node) => node.node_type === "file" && relevantFilePaths.has(node.file_path))
    .map((node) => node.id);
  const remainingEdgeBudget = MAX_EDGE_ROWS - edges.size;
  const incomingImportEdges = await fetchIncomingEdges(
    repositoryId,
    generationId,
    fileIds,
    ["IMPORTS"],
    remainingEdgeBudget
  );
  for (const edge of incomingImportEdges.edges) edges.set(edge.id, edge);
  if (incomingImportEdges.truncated) {
    limitations.add(`Analysis reached the ${MAX_EDGE_ROWS} relationship evidence limit.`);
  }
  const importSourceIds = incomingImportEdges.edges
    .map((edge) => edge.sourceNodeId)
    .filter((id) => !nodes.has(id));
  const importSourceNodes = await fetchNodesByIds(repositoryId, generationId, importSourceIds);
  for (const node of importSourceNodes) nodes.set(node.id, node);

  finalTraversal = traverseImpactGraph({
    repositoryId,
    generationId,
    targetSymbolId,
    nodes: Array.from(nodes.values()),
    edges: Array.from(edges.values()),
    options: { maxDepth, limit },
    additionalLimitations: Array.from(limitations),
  });
  if (!finalTraversal.result) return null;
  return limitations.size > 0
    ? { ...finalTraversal.result, isTruncated: true }
    : finalTraversal.result;
}

function traverseImpactGraph(snapshot: ImpactGraphSnapshot): TraversalOutput {
  const settings = normalizeImpactAnalysisOptions({
    maxDepth: snapshot.options?.maxDepth ?? DEFAULT_MAX_DEPTH,
    limit: snapshot.options?.limit,
  });
  const inScopeNodes = snapshot.nodes.filter(
    (node) =>
      node.repository_id === snapshot.repositoryId &&
      node.generation_id === snapshot.generationId
  );
  const nodeById = new Map(inScopeNodes.map((node) => [node.id, node]));
  const target = nodeById.get(snapshot.targetSymbolId);
  if (!target || target.node_type === "file") return { result: null, frontierIds: [] };

  const summaryById = new Map(
    inScopeNodes.map((node) => [node.id, toNodeSummary(node)])
  );
  const fileByPath = new Map(
    inScopeNodes
      .filter((node) => node.node_type === "file")
      .map((node) => [node.file_path, node])
  );
  const incomingByTarget = new Map<string, ImpactEdgeRow[]>();
  for (const edge of snapshot.edges) {
    if (
      edge.repositoryId !== snapshot.repositoryId ||
      edge.generationId !== snapshot.generationId ||
      !SYMBOL_DEPENDENCY_TYPES.includes(edge.relationshipType as (typeof SYMBOL_DEPENDENCY_TYPES)[number]) ||
      !nodeById.has(edge.sourceNodeId) ||
      !nodeById.has(edge.targetNodeId)
    ) continue;
    const incoming = incomingByTarget.get(edge.targetNodeId) ?? [];
    incoming.push(edge);
    incomingByTarget.set(edge.targetNodeId, incoming);
  }
  for (const incoming of incomingByTarget.values()) {
    incoming.sort((left, right) =>
      left.sourceFilePath.localeCompare(right.sourceFilePath) ||
      left.startLine - right.startLine ||
      left.id.localeCompare(right.id)
    );
  }

  const targetSummary = toNodeSummary(target);
  const bestById = new Map<string, { node: PersistedStructuralNode; depth: number; paths: ImpactEvidenceStep[][] }>([
    [target.id, { node: target, depth: 0, paths: [[]] }],
  ]);
  let frontier = [target.id];
  let isTruncated = false;

  for (let depth = 1; depth <= settings.maxDepth && frontier.length > 0; depth += 1) {
    const candidates = new Map<string, { node: PersistedStructuralNode; paths: ImpactEvidenceStep[][] }>();
    for (const currentId of frontier) {
      const current = bestById.get(currentId);
      const currentNode = current && nodeById.get(currentId);
      if (!current || !currentNode) continue;

      const dependencyTargets = new Set<string>();
      if (currentNode.node_type !== "file") dependencyTargets.add(currentId);
      const containingFile = fileByPath.get(currentNode.file_path);
      if (containingFile) dependencyTargets.add(containingFile.id);

      const edgeIds = new Set<string>();
      const candidateEdges: ImpactEdgeRow[] = [];
      for (const dependencyTarget of dependencyTargets) {
        for (const edge of incomingByTarget.get(dependencyTarget) ?? []) {
          if (dependencyTarget !== currentId) continue;
          if (edgeIds.has(edge.id)) continue;
          edgeIds.add(edge.id);
          candidateEdges.push(edge);
        }
      }

      for (const edge of candidateEdges) {
        const source = nodeById.get(edge.sourceNodeId);
        const destination = nodeById.get(edge.targetNodeId);
        const sourceSummary = summaryById.get(edge.sourceNodeId);
        const destinationSummary = summaryById.get(edge.targetNodeId);
        if (!source || !destination || !sourceSummary || !destinationSummary) continue;
        const previous = bestById.get(source.id);
        if (previous && previous.depth < depth) continue;

        const step: ImpactEvidenceStep = {
          edgeId: edge.id,
          relationshipType: edge.relationshipType as DependencyType,
          source: sourceSummary,
          destination: destinationSummary,
          sourceFilePath: edge.sourceFilePath,
          startLine: edge.startLine,
          endLine: edge.endLine,
        };
        const paths = current.paths
          .map((path) => [...path, step])
          .slice(0, EVIDENCE_PATHS_PER_IMPACT);
        const candidate = candidates.get(source.id);
        if (candidate) {
          appendUniquePaths(candidate.paths, paths);
        } else {
          const existingAtDepth = previous?.depth === depth ? previous.paths : [];
          candidates.set(source.id, {
            node: source,
            paths: [...existingAtDepth, ...paths].slice(0, EVIDENCE_PATHS_PER_IMPACT),
          });
        }
      }
    }

    const newCandidates = Array.from(candidates.entries())
      .filter(([id]) => bestById.get(id)?.depth !== depth)
      .sort(([, left], [, right]) => compareNodes(left.node, right.node));
    const remaining = Math.max(0, settings.limit - (bestById.size - 1));
    const accepted = newCandidates.slice(0, remaining);
    if (accepted.length < newCandidates.length) isTruncated = true;

    const nextFrontier: string[] = [];
    for (const [id, candidate] of candidates) {
      const existing = bestById.get(id);
      if (existing?.depth === depth) {
        appendUniquePaths(existing.paths, candidate.paths);
      }
    }
    for (const [id, candidate] of accepted) {
      bestById.set(id, { node: candidate.node, depth, paths: candidate.paths });
      nextFrontier.push(id);
    }
    frontier = nextFrontier;
  }

  const allImpacts = Array.from(bestById.entries())
    .filter(([id]) => id !== target.id)
    .map(([, impact]) => toImpactRecord(impact.node, impact.depth, impact.paths))
    .sort((left, right) => left.depth - right.depth || compareSummaries(left.node, right.node));
  const impacts = allImpacts.filter((impact) => impact.node.nodeType !== "file");
  const fileDependencyImpacts = allImpacts.filter((impact) => impact.node.nodeType === "file");
  const moduleSeedFileIds = new Set([
    ...impacts.map((impact) => impact.node.nodeType === "file"
      ? impact.node.id
      : fileByPath.get(impact.node.filePath)?.id),
    fileByPath.get(target.file_path)?.id,
  ].filter((id): id is string => Boolean(id)));
  const moduleImpactsById = new Map<string, ImpactRecord>();
  for (const edge of snapshot.edges) {
    if (
      edge.relationshipType !== "IMPORTS" ||
      edge.repositoryId !== snapshot.repositoryId ||
      edge.generationId !== snapshot.generationId ||
      !moduleSeedFileIds.has(edge.targetNodeId)
    ) continue;
    const source = nodeById.get(edge.sourceNodeId);
    const sourceSummary = summaryById.get(edge.sourceNodeId);
    const destinationSummary = summaryById.get(edge.targetNodeId);
    if (!source || source.node_type !== "file" || !destinationSummary || !sourceSummary) continue;
    const step: ImpactEvidenceStep = {
      edgeId: edge.id,
      relationshipType: "IMPORTS",
      source: sourceSummary,
      destination: destinationSummary,
      sourceFilePath: edge.sourceFilePath,
      startLine: edge.startLine,
      endLine: edge.endLine,
    };
    const existing = moduleImpactsById.get(source.id);
    if (existing) appendUniquePaths(existing.evidencePaths, [[step]]);
    else moduleImpactsById.set(source.id, {
      node: sourceSummary,
      depth: 1,
      classification: "potential-module",
      evidencePaths: [[step]],
    });
  }
  const sortedModuleImpacts = Array.from(moduleImpactsById.values())
    .sort((left, right) => compareSummaries(left.node, right.node));
  if (sortedModuleImpacts.length > settings.limit) isTruncated = true;
  const affectedFiles = new Map<string, AffectedFileRecord>();
  for (const impact of [...impacts, ...fileDependencyImpacts]) {
    const persistedFile = impact.node.nodeType === "file"
      ? nodeById.get(impact.node.id)
      : fileByPath.get(impact.node.filePath);
    const filePath = persistedFile?.file_path ?? impact.node.filePath;
    const fileSummary = persistedFile ? toNodeSummary(persistedFile) : null;
    const existing = affectedFiles.get(filePath);
    if (existing && existing.depth <= impact.depth) {
      if (existing.depth === impact.depth) appendUniquePaths(existing.evidencePaths, impact.evidencePaths);
      continue;
    }
    affectedFiles.set(filePath, {
      filePath,
      file: fileSummary,
      depth: impact.depth,
      classification: impact.depth === 1 ? "direct" : "indirect",
      // File records aggregate evidence across symbols in the file. Keep their
      // path arrays independent so that aggregation cannot mutate a symbol's paths.
      evidencePaths: impact.evidencePaths.map((path) => [...path]),
    });
  }

  const targetFile = fileByPath.get(target.file_path);
  const limitations = [
    "Impact results reflect statically resolved graph relationships and do not prove runtime failure.",
    "File-level IMPORTS indicate module dependency, not proof that the importing file uses the changed symbol.",
    `Traversal stops at the configured maximum depth of ${settings.maxDepth}.`,
    `At most ${EVIDENCE_PATHS_PER_IMPACT} shortest evidence paths are retained per impact.`,
    ...(snapshot.additionalLimitations ?? []),
  ];

  return {
    result: {
      repositoryId: snapshot.repositoryId,
      generationId: snapshot.generationId,
      maxDepth: settings.maxDepth,
      resultLimit: settings.limit,
      target: {
        symbol: targetSummary,
        containingFile: targetFile ? toNodeSummary(targetFile) : null,
      },
      directImpacts: impacts.filter((impact) => impact.depth === 1),
      indirectImpacts: impacts.filter((impact) => impact.depth > 1),
      potentialModuleImpacts: sortedModuleImpacts.slice(0, settings.limit),
      affectedFiles: Array.from(affectedFiles.values()).sort(
        (left, right) => left.depth - right.depth || left.filePath.localeCompare(right.filePath)
      ),
      isTruncated,
      limitations: Array.from(new Set(limitations)),
    },
    frontierIds: frontier,
  };
}

function appendUniquePaths(
  destination: ImpactEvidenceStep[][],
  additions: ImpactEvidenceStep[][]
): void {
  const fingerprints = new Set(destination.map((path) => path.map((step) => step.edgeId).join("/")));
  for (const path of additions) {
    const fingerprint = path.map((step) => step.edgeId).join("/");
    if (fingerprints.has(fingerprint)) continue;
    fingerprints.add(fingerprint);
    if (destination.length >= EVIDENCE_PATHS_PER_IMPACT) break;
    destination.push(path);
  }
}

function toImpactRecord(
  node: PersistedStructuralNode,
  depth: number,
  evidencePaths: ImpactEvidenceStep[][]
): ImpactRecord {
  return {
    node: toNodeSummary(node),
    depth,
    classification: depth === 1 ? "direct" : "indirect",
    evidencePaths,
  };
}

function compareNodes(left: PersistedStructuralNode, right: PersistedStructuralNode): number {
  return left.file_path.localeCompare(right.file_path) ||
    left.start_line - right.start_line ||
    left.id.localeCompare(right.id);
}

function compareSummaries(left: StructuralNodeSummary, right: StructuralNodeSummary): number {
  return left.filePath.localeCompare(right.filePath) ||
    left.startLine - right.startLine ||
    left.id.localeCompare(right.id);
}

function toNodeSummary(node: PersistedStructuralNode): StructuralNodeSummary {
  return {
    id: node.id,
    nodeType: node.node_type,
    name: node.name,
    qualifiedName: node.qualified_name,
    filePath: node.file_path,
    startLine: node.start_line,
    endLine: node.end_line,
    metadata: node.node_type === "file"
      ? { language: node.metadata?.language ?? null }
      : node.metadata ?? {},
  };
}

async function fetchFileNodes(
  repositoryId: string,
  generationId: string,
  filePaths: string[]
): Promise<PersistedStructuralNode[]> {
  const uniquePaths = Array.from(new Set(filePaths));
  const files: PersistedStructuralNode[] = [];
  const supabase = await getSupabaseAdminClient();
  for (let index = 0; index < uniquePaths.length; index += 100) {
    const { data, error } = await supabase
      .from("structural_nodes")
      .select(NODE_SELECT)
      .eq("repository_id", repositoryId)
      .eq("generation_id", generationId)
      .eq("node_type", "file")
      .in("file_path", uniquePaths.slice(index, index + 100));
    if (error) throw new Error("Failed to load impact file nodes", { cause: error });
    files.push(...((data ?? []) as unknown as PersistedStructuralNode[]));
  }
  return files;
}

async function fetchNodesByIds(
  repositoryId: string,
  generationId: string,
  ids: string[]
): Promise<PersistedStructuralNode[]> {
  const uniqueIds = Array.from(new Set(ids));
  const nodes: PersistedStructuralNode[] = [];
  const supabase = await getSupabaseAdminClient();
  for (let index = 0; index < uniqueIds.length; index += 100) {
    const { data, error } = await supabase
      .from("structural_nodes")
      .select(NODE_SELECT)
      .eq("repository_id", repositoryId)
      .eq("generation_id", generationId)
      .in("id", uniqueIds.slice(index, index + 100));
    if (error) throw new Error("Failed to load impact source nodes", { cause: error });
    nodes.push(...((data ?? []) as unknown as PersistedStructuralNode[]));
  }
  return nodes;
}

async function fetchIncomingEdges(
  repositoryId: string,
  generationId: string,
  targetIds: string[],
  relationshipTypes: readonly DependencyType[],
  maxRows: number
): Promise<{ edges: ImpactEdgeRow[]; truncated: boolean }> {
  if (targetIds.length === 0 || maxRows <= 0) {
    return { edges: [], truncated: targetIds.length > 0 && maxRows <= 0 };
  }

  const rows: ImpactEdgeDatabaseRow[] = [];
  const uniqueTargets = Array.from(new Set(targetIds));
  const supabase = await getSupabaseAdminClient();
  for (let index = 0; index < uniqueTargets.length; index += 50) {
    const batchTargets = uniqueTargets.slice(index, index + 50);
    let offset = 0;
    while (rows.length <= maxRows) {
      const pageSize = Math.min(EDGE_PAGE_SIZE, maxRows + 1 - rows.length);
      if (pageSize <= 0) break;
      const { data, error } = await supabase
        .from("structural_edges")
        .select(EDGE_SELECT)
        .eq("repository_id", repositoryId)
        .eq("generation_id", generationId)
        .in("target_node_id", batchTargets)
        .in("relationship_type", [...relationshipTypes])
        .order("source_file_path", { ascending: true })
        .order("start_line", { ascending: true })
        .order("id", { ascending: true })
        .range(offset, offset + pageSize - 1);
      if (error) throw new Error("Failed to query incoming impact relationships", { cause: error });
      const page = (data ?? []) as unknown as ImpactEdgeDatabaseRow[];
      rows.push(...page);
      if (page.length < pageSize || rows.length > maxRows) break;
      offset += page.length;
    }
    if (rows.length > maxRows) break;
  }

  return {
    edges: rows.slice(0, maxRows).map(toImpactEdge),
    truncated: rows.length > maxRows,
  };
}

async function getSupabaseAdminClient() {
  const { getSupabaseAdmin } = await import("@/lib/supabase/admin");
  return getSupabaseAdmin();
}

function toImpactEdge(row: ImpactEdgeDatabaseRow): ImpactEdgeRow {
  return {
    id: row.id,
    repositoryId: row.repository_id,
    generationId: row.generation_id,
    relationshipType: row.relationship_type,
    sourceNodeId: row.source_node_id,
    targetNodeId: row.target_node_id,
    sourceFilePath: row.source_file_path,
    startLine: row.start_line,
    endLine: row.end_line,
    metadata: row.metadata ?? {},
  };
}
