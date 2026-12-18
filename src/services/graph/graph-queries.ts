import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getActiveRepositoryGeneration } from "@/services/repository/active-generation";
import type {
  PersistedStructuralNode,
  StructuralEdgeSummary,
  StructuralNodeSummary,
  StructuralRelationshipType,
} from "@/types/structural-graph";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

interface EdgeRow {
  id: string;
  relationship_type: StructuralRelationshipType;
  source_node_id: string;
  target_node_id: string;
  source_file_path: string;
  start_line: number;
  end_line: number;
  metadata: Record<string, unknown>;
}

export interface RepositoryGraphOverview {
  repositoryId: string;
  generationId: string | null;
  nodes: StructuralNodeSummary[];
  edges: StructuralEdgeSummary[];
}

export interface FileGraphDetails {
  repositoryId: string;
  generationId: string | null;
  filePath: string;
  fileNode: StructuralNodeSummary | null;
  definedSymbols: StructuralNodeSummary[];
  functions: StructuralNodeSummary[];
  imports: StructuralNodeSummary[];
  dependencies: StructuralNodeSummary[];
  edges: StructuralEdgeSummary[];
}

export interface SymbolRelationshipsResult {
  repositoryId: string;
  generationId: string;
  symbol: StructuralNodeSummary;
  containedBy: StructuralNodeSummary[];
  contains: StructuralNodeSummary[];
  callers: StructuralNodeSummary[];
  callees: StructuralNodeSummary[];
  references: StructuralNodeSummary[];
  referencedBy: StructuralNodeSummary[];
  edges: StructuralEdgeSummary[];
}

export function clampGraphLimit(rawLimit: number | undefined): number {
  if (typeof rawLimit !== "number" || !Number.isFinite(rawLimit)) {
    return DEFAULT_LIMIT;
  }
  return Math.max(1, Math.min(MAX_LIMIT, Math.trunc(rawLimit)));
}

export async function getRepositoryGraphOverview(
  repositoryId: string,
  rawLimit?: number
): Promise<RepositoryGraphOverview> {
  const limit = clampGraphLimit(rawLimit);
  const generationId = await getActiveRepositoryGeneration(repositoryId);

  if (!generationId) {
    return { repositoryId, generationId: null, nodes: [], edges: [] };
  }

  const supabase = getSupabaseAdmin();
  const [nodesRes, edgesRes] = await Promise.all([
    supabase
      .from("structural_nodes")
      .select(
        "id, repository_id, generation_id, node_type, name, qualified_name, file_path, start_line, end_line, metadata"
      )
      .eq("repository_id", repositoryId)
      .eq("generation_id", generationId)
      .order("file_path", { ascending: true })
      .order("start_line", { ascending: true })
      .limit(limit),
    supabase
      .from("structural_edges")
      .select(
        "id, relationship_type, source_node_id, target_node_id, source_file_path, start_line, end_line, metadata"
      )
      .eq("repository_id", repositoryId)
      .eq("generation_id", generationId)
      .order("source_file_path", { ascending: true })
      .order("start_line", { ascending: true })
      .limit(limit),
  ]);

  if (nodesRes.error) {
    throw new Error("Failed to query structural nodes", {
      cause: nodesRes.error,
    });
  }
  if (edgesRes.error) {
    throw new Error("Failed to query structural edges", {
      cause: edgesRes.error,
    });
  }

  return {
    repositoryId,
    generationId,
    nodes: ((nodesRes.data ?? []) as PersistedStructuralNode[]).map(toNodeSummary),
    edges: ((edgesRes.data ?? []) as EdgeRow[]).map(toEdgeSummary),
  };
}

export async function getFileGraphDetails(
  repositoryId: string,
  filePath: string,
  rawLimit?: number
): Promise<FileGraphDetails> {
  const limit = clampGraphLimit(rawLimit);
  const generationId = await getActiveRepositoryGeneration(repositoryId);

  if (!generationId) {
    return {
      repositoryId,
      generationId: null,
      filePath,
      fileNode: null,
      definedSymbols: [],
      functions: [],
      imports: [],
      dependencies: [],
      edges: [],
    };
  }

  const supabase = getSupabaseAdmin();
  const [nodesRes, edgesRes] = await Promise.all([
    supabase
      .from("structural_nodes")
      .select(
        "id, repository_id, generation_id, node_type, name, qualified_name, file_path, start_line, end_line, metadata"
      )
      .eq("repository_id", repositoryId)
      .eq("generation_id", generationId)
      .eq("file_path", filePath)
      .order("start_line", { ascending: true })
      .limit(limit),
    supabase
      .from("structural_edges")
      .select(
        "id, relationship_type, source_node_id, target_node_id, source_file_path, start_line, end_line, metadata"
      )
      .eq("repository_id", repositoryId)
      .eq("generation_id", generationId)
      .eq("source_file_path", filePath)
      .order("start_line", { ascending: true })
      .limit(limit),
  ]);

  if (nodesRes.error) {
    throw new Error("Failed to query file structural nodes", {
      cause: nodesRes.error,
    });
  }
  if (edgesRes.error) {
    throw new Error("Failed to query file structural edges", {
      cause: edgesRes.error,
    });
  }

  const fileNodes = ((nodesRes.data ?? []) as PersistedStructuralNode[]).map(
    toNodeSummary
  );
  const edges = ((edgesRes.data ?? []) as EdgeRow[]).map(toEdgeSummary);

  const fileNode = fileNodes.find((n) => n.nodeType === "file") ?? null;
  const definedSymbols = fileNodes.filter((n) => n.nodeType !== "file");
  const functions = definedSymbols.filter(
    (n) => n.nodeType === "function" || n.nodeType === "method"
  );

  const localIds = new Set(fileNodes.map((n) => n.id));
  const externalTargetIds = Array.from(
    new Set(
      edges
        .map((e) => e.targetNodeId)
        .filter((targetId) => !localIds.has(targetId))
    )
  ).slice(0, limit);

  const externalNodes = await fetchNodesByIds(
    repositoryId,
    generationId,
    externalTargetIds
  );
  const externalById = new Map(externalNodes.map((n) => [n.id, n]));

  const importTargetIds = new Set(
    edges
      .filter((e) => e.relationshipType === "IMPORTS")
      .map((e) => e.targetNodeId)
  );
  const imports = Array.from(importTargetIds)
    .map((id) => externalById.get(id))
    .filter((n): n is StructuralNodeSummary => Boolean(n));

  const dependencyIds = new Set(
    edges
      .filter(
        (e) =>
          e.relationshipType === "IMPORTS" ||
          e.relationshipType === "CALLS" ||
          e.relationshipType === "REFERENCES"
      )
      .map((e) => e.targetNodeId)
      .filter((id) => !localIds.has(id))
  );
  const dependencies = Array.from(dependencyIds)
    .map((id) => externalById.get(id))
    .filter((n): n is StructuralNodeSummary => Boolean(n));

  return {
    repositoryId,
    generationId,
    filePath,
    fileNode,
    definedSymbols,
    functions,
    imports,
    dependencies,
    edges,
  };
}

export async function getSymbolRelationships(
  repositoryId: string,
  symbolId: string,
  rawLimit?: number
): Promise<SymbolRelationshipsResult | null> {
  const limit = clampGraphLimit(rawLimit);
  const generationId = await getActiveRepositoryGeneration(repositoryId);

  if (!generationId) {
    return null;
  }

  const supabase = getSupabaseAdmin();
  const { data: symbolData, error: symbolError } = await supabase
    .from("structural_nodes")
    .select(
      "id, repository_id, generation_id, node_type, name, qualified_name, file_path, start_line, end_line, metadata"
    )
    .eq("repository_id", repositoryId)
    .eq("generation_id", generationId)
    .eq("id", symbolId)
    .maybeSingle();

  if (symbolError) {
    throw new Error("Failed to query structural symbol", {
      cause: symbolError,
    });
  }

  if (!symbolData) {
    return null;
  }

  const symbol = toNodeSummary(symbolData as PersistedStructuralNode);

  const [outgoingRes, incomingRes] = await Promise.all([
    supabase
      .from("structural_edges")
      .select(
        "id, relationship_type, source_node_id, target_node_id, source_file_path, start_line, end_line, metadata"
      )
      .eq("repository_id", repositoryId)
      .eq("generation_id", generationId)
      .eq("source_node_id", symbolId)
      .order("start_line", { ascending: true })
      .limit(limit),
    supabase
      .from("structural_edges")
      .select(
        "id, relationship_type, source_node_id, target_node_id, source_file_path, start_line, end_line, metadata"
      )
      .eq("repository_id", repositoryId)
      .eq("generation_id", generationId)
      .eq("target_node_id", symbolId)
      .order("start_line", { ascending: true })
      .limit(limit),
  ]);

  if (outgoingRes.error) {
    throw new Error("Failed to query outgoing symbol edges", {
      cause: outgoingRes.error,
    });
  }
  if (incomingRes.error) {
    throw new Error("Failed to query incoming symbol edges", {
      cause: incomingRes.error,
    });
  }

  const outgoing = ((outgoingRes.data ?? []) as EdgeRow[]).map(toEdgeSummary);
  const incoming = ((incomingRes.data ?? []) as EdgeRow[]).map(toEdgeSummary);

  const relatedIds = Array.from(
    new Set([
      ...outgoing.map((e) => e.targetNodeId),
      ...incoming.map((e) => e.sourceNodeId),
    ])
  ).slice(0, limit * 2);

  const relatedNodes = await fetchNodesByIds(
    repositoryId,
    generationId,
    relatedIds
  );
  const relatedById = new Map(relatedNodes.map((n) => [n.id, n]));

  const pickNodes = (
    edgeList: StructuralEdgeSummary[],
    relType: StructuralRelationshipType,
    direction: "source" | "target"
  ) =>
    dedupeNodes(
      edgeList
        .filter((e) => e.relationshipType === relType)
        .map((e) =>
          relatedById.get(
            direction === "source" ? e.sourceNodeId : e.targetNodeId
          )
        )
        .filter((n): n is StructuralNodeSummary => Boolean(n))
    );

  return {
    repositoryId,
    generationId,
    symbol,
    containedBy: pickNodes(incoming, "CONTAINS", "source"),
    contains: pickNodes(outgoing, "CONTAINS", "target"),
    callers: pickNodes(incoming, "CALLS", "source"),
    callees: pickNodes(outgoing, "CALLS", "target"),
    references: pickNodes(outgoing, "REFERENCES", "target"),
    referencedBy: pickNodes(incoming, "REFERENCES", "source"),
    edges: [...outgoing, ...incoming],
  };
}

async function fetchNodesByIds(
  repositoryId: string,
  generationId: string,
  ids: string[]
): Promise<StructuralNodeSummary[]> {
  if (ids.length === 0) return [];

  const { data, error } = await getSupabaseAdmin()
    .from("structural_nodes")
    .select(
      "id, repository_id, generation_id, node_type, name, qualified_name, file_path, start_line, end_line, metadata"
    )
    .eq("repository_id", repositoryId)
    .eq("generation_id", generationId)
    .in("id", ids);

  if (error) {
    throw new Error("Failed to load related structural nodes", { cause: error });
  }

  return ((data ?? []) as PersistedStructuralNode[]).map(toNodeSummary);
}

function dedupeNodes(nodes: StructuralNodeSummary[]): StructuralNodeSummary[] {
  const seen = new Set<string>();
  const result: StructuralNodeSummary[] = [];
  for (const node of nodes) {
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    result.push(node);
  }
  return result;
}

function toNodeSummary(row: PersistedStructuralNode): StructuralNodeSummary {
  return {
    id: row.id,
    nodeType: row.node_type,
    name: row.name,
    qualifiedName: row.qualified_name,
    filePath: row.file_path,
    startLine: row.start_line,
    endLine: row.end_line,
    metadata:
      row.node_type === "file"
        ? { language: row.metadata?.language ?? null }
        : row.metadata ?? {},
  };
}

function toEdgeSummary(row: EdgeRow): StructuralEdgeSummary {
  return {
    id: row.id,
    relationshipType: row.relationship_type,
    sourceNodeId: row.source_node_id,
    targetNodeId: row.target_node_id,
    sourceFilePath: row.source_file_path,
    startLine: row.start_line,
    endLine: row.end_line,
    metadata: row.metadata ?? {},
  };
}
