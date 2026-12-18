import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type {
  ExtractedFileStructure,
  PersistedStructuralNode,
  ResolvedStructuralEdgeInput,
} from "@/types/structural-graph";
import { resolveRepositoryGraphEdges } from "./graph-resolver";

const NODE_CONFLICT_COLUMNS =
  "repository_id,generation_id,node_type,file_path,name,start_line,end_line";
const EDGE_CONFLICT_COLUMNS =
  "repository_id,generation_id,source_node_id,target_node_id,relationship_type,source_file_path,start_line,end_line";
const NODE_PAGE_SIZE = 1_000;
const EDGE_BATCH_SIZE = 500;

export async function upsertFileStructuralNodes(
  repositoryId: string,
  generationId: string,
  structure: ExtractedFileStructure
): Promise<void> {
  const rows = [
    {
      repository_id: repositoryId,
      generation_id: generationId,
      node_type: "file" as const,
      name: structure.filePath,
      qualified_name: structure.filePath,
      file_path: structure.filePath,
      start_line: 1,
      end_line: Math.max(1, structure.lineCount),
      metadata: {
        language: structure.language,
        imports: structure.imports,
        exports: structure.exports,
        calls: structure.calls,
        references: structure.references,
      },
    },
    ...structure.symbols.map((symbol) => ({
      repository_id: repositoryId,
      generation_id: generationId,
      node_type: symbol.nodeType,
      name: symbol.name,
      qualified_name: symbol.qualifiedName,
      file_path: structure.filePath,
      start_line: symbol.startLine,
      end_line: symbol.endLine,
      metadata: {
        exported: symbol.exported,
        ...(symbol.parentClassName
          ? { parentClassName: symbol.parentClassName }
          : {}),
      },
    })),
  ];

  const { error } = await getSupabaseAdmin()
    .from("structural_nodes")
    .upsert(rows as never[], {
      onConflict: NODE_CONFLICT_COLUMNS,
      ignoreDuplicates: false,
    });

  if (error) {
    throw new Error(
      `Failed to persist structural nodes for ${structure.filePath}`,
      { cause: error }
    );
  }
}

export async function buildAndPersistRepositoryGraphEdges(
  repositoryId: string,
  generationId: string
): Promise<{ nodeCount: number; edgeCount: number }> {
  const nodes = await fetchGenerationNodes(repositoryId, generationId);
  const edges = resolveRepositoryGraphEdges(nodes);

  for (let i = 0; i < edges.length; i += EDGE_BATCH_SIZE) {
    const batch: ResolvedStructuralEdgeInput[] = edges.slice(
      i,
      i + EDGE_BATCH_SIZE
    );
    const { error } = await getSupabaseAdmin()
      .from("structural_edges")
      .upsert(batch as never[], {
        onConflict: EDGE_CONFLICT_COLUMNS,
        ignoreDuplicates: true,
      });

    if (error) {
      throw new Error("Failed to persist structural graph edges", {
        cause: error,
      });
    }
  }

  return { nodeCount: nodes.length, edgeCount: edges.length };
}

export async function deleteRepositoryGraphGeneration(
  repositoryId: string,
  generationId: string | null,
  activeGenerationId: string | null
): Promise<void> {
  if (!generationId) {
    return;
  }

  if (generationId === activeGenerationId) {
    throw new Error("Refusing to delete active structural graph generation");
  }

  const { error } = await getSupabaseAdmin()
    .from("structural_nodes")
    .delete()
    .eq("repository_id", repositoryId)
    .eq("generation_id", generationId);

  if (error) {
    throw new Error("Failed to delete retired structural graph generation", {
      cause: error,
    });
  }
}

async function fetchGenerationNodes(
  repositoryId: string,
  generationId: string
): Promise<PersistedStructuralNode[]> {
  const allNodes: PersistedStructuralNode[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await getSupabaseAdmin()
      .from("structural_nodes")
      .select(
        "id, repository_id, generation_id, node_type, name, qualified_name, file_path, start_line, end_line, metadata"
      )
      .eq("repository_id", repositoryId)
      .eq("generation_id", generationId)
      .order("file_path", { ascending: true })
      .order("start_line", { ascending: true })
      .range(offset, offset + NODE_PAGE_SIZE - 1);

    if (error) {
      throw new Error("Failed to load structural nodes for edge resolution", {
        cause: error,
      });
    }

    const batch = (data ?? []) as PersistedStructuralNode[];
    allNodes.push(...batch);
    if (batch.length < NODE_PAGE_SIZE) {
      break;
    }
    offset += NODE_PAGE_SIZE;
  }

  return allNodes;
}
