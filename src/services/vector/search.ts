import qdrant from "./qdrant";
import { CODE_COLLECTION } from "./collection";
import { generateEmbedding } from "./embedding";
import { parseCodeChunkPayload } from "./query-terms";
import { getActiveRepositoryGeneration } from "@/services/repository/active-generation";

export interface CodeSearchResult {
  score: number;
  repositoryId: string;
  filePath: string;
  language: string;
  symbolName: string;
  symbolType: string;
  content: string;
  startLine: number;
  endLine: number;
}

export interface SearchOptions {
  repositoryId: string;
  query: string;
  limit?: number;
  generationId?: string | null;
}

export interface VectorSearchDeps {
  qdrantClient?: Pick<typeof qdrant, "query">;
  embedQuery?: typeof generateEmbedding;
  getActiveGeneration?: typeof getActiveRepositoryGeneration;
}

export async function searchCodebase(
  {
    repositoryId,
    query,
    limit = 5,
    generationId: providedGenerationId,
  }: SearchOptions,
  deps?: VectorSearchDeps
): Promise<CodeSearchResult[]> {
  const embedQuery = deps?.embedQuery ?? generateEmbedding;
  const qdrantClient = deps?.qdrantClient ?? qdrant;

  const generationId =
    providedGenerationId !== undefined
      ? providedGenerationId
      : deps?.getActiveGeneration
        ? await deps.getActiveGeneration(repositoryId)
        : await getActiveRepositoryGeneration(repositoryId);
  const queryVector = await embedQuery(query);

  const results = await qdrantClient.query(CODE_COLLECTION, {
    query: queryVector,
    limit,
    with_payload: true,
    filter: {
      must: [
        {
          key: "repositoryId",
          match: {
            value: repositoryId,
          },
        },
        generationId
          ? { key: "generationId", match: { value: generationId } }
          // Before the first generation activation, existing indexed points
          // are the repository's legacy active generation.
          : { is_empty: { key: "generationId" } },
      ],
    },
  });

  return results.points
    .map((result) => {
      const payload = parseCodeChunkPayload(result.payload);

      if (!payload) {
        return null;
      }

      return {
        score: result.score,
        repositoryId: payload.repositoryId,
        filePath: payload.filePath,
        language: payload.language,
        symbolName: payload.symbolName,
        symbolType: payload.symbolType,
        content: payload.content,
        startLine: payload.startLine,
        endLine: payload.endLine,
      };
    })
    .filter((result): result is CodeSearchResult => result !== null);
}
