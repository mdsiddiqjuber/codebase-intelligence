import { getActiveRepositoryGeneration } from "@/services/repository/active-generation";
import { CODE_COLLECTION } from "./collection";
import qdrant from "./qdrant";
import {
  buildRepositoryGenerationFilter,
  extractQuerySignals,
  parseCodeChunkPayload,
  type CodeChunkPayload,
  type QuerySignals,
} from "./query-terms";
import type { CodeSearchResult } from "./search";

const CANDIDATE_MULTIPLIER = 3;
const MAX_CANDIDATES = 60;

export interface LexicalSearchOptions {
  repositoryId: string;
  query: string;
  limit?: number;
  generationId?: string | null;
}

export interface LexicalSearchDeps {
  qdrantClient?: Pick<typeof qdrant, "scroll">;
  getActiveGeneration?: typeof getActiveRepositoryGeneration;
}

function scoreLexicalCandidate(
  payload: CodeChunkPayload,
  signals: QuerySignals
): number {
  let score = 0;
  const lowerPath = payload.filePath.toLowerCase();
  const lowerContent = payload.content.toLowerCase();

  for (const hint of signals.filePathHints) {
    const lowerHint = hint.toLowerCase();
    if (lowerPath === lowerHint) {
      score += 12;
    } else if (lowerPath.endsWith(`/${lowerHint}`) || lowerPath.endsWith(lowerHint)) {
      score += 9;
    } else if (lowerPath.includes(lowerHint)) {
      score += 6;
    }
  }

  for (const keyword of signals.keywords) {
    const lowerKeyword = keyword.toLowerCase();
    if (payload.content.includes(keyword)) {
      score += 4;
    } else if (lowerContent.includes(lowerKeyword)) {
      score += 2.5;
    }

    if (lowerPath.includes(lowerKeyword)) {
      score += 2;
    }
  }

  return score;
}

export async function searchLexicalCode(
  {
    repositoryId,
    query,
    limit = 5,
    generationId: providedGenerationId,
  }: LexicalSearchOptions,
  deps?: LexicalSearchDeps
): Promise<CodeSearchResult[]> {
  const signals = extractQuerySignals(query);
  if (signals.keywords.length === 0 && signals.filePathHints.length === 0) {
    return [];
  }

  const getActiveGeneration =
    deps?.getActiveGeneration ?? getActiveRepositoryGeneration;
  const qdrantClient = deps?.qdrantClient ?? qdrant;

  const generationId =
    providedGenerationId !== undefined
      ? providedGenerationId
      : await getActiveGeneration(repositoryId);

  const candidateLimit = Math.min(limit * CANDIDATE_MULTIPLIER, MAX_CANDIDATES);
  const baseFilter = buildRepositoryGenerationFilter(repositoryId, generationId);
  const pointsById = new Map<string, { id: string | number; payload?: Record<string, unknown> | null }>();

  const collectPoints = (
    points: Array<{ id: string | number; payload?: Record<string, unknown> | null }>
  ) => {
    for (const point of points) {
      const key = `${typeof point.id}:${String(point.id)}`;
      if (!pointsById.has(key)) {
        pointsById.set(key, point);
      }
    }
  };

  // 1. Targeted file-path lookup first so path matches are never crowded out
  // by broad content/token matches in large repositories.
  if (signals.filePathHints.length > 0) {
    const pathPage = await qdrantClient.scroll(CODE_COLLECTION, {
      filter: {
        must: baseFilter,
        should: signals.filePathHints.map((hint) => ({
          key: "filePath",
          match: { text: hint },
        })),
      },
      limit: candidateLimit,
      with_payload: true,
      with_vector: false,
    });
    collectPoints(pathPage.points);
  }

  // 2. Targeted identifier/all-keyword content lookup before broad text_any.
  const specificTerms =
    signals.identifiers.length > 0
      ? signals.identifiers
      : signals.keywords.filter((k) => !signals.filePathHints.includes(k));

  if (pointsById.size < candidateLimit && specificTerms.length > 0) {
    const exactPage = await qdrantClient.scroll(CODE_COLLECTION, {
      filter: {
        must: [
          ...baseFilter,
          {
            key: "content",
            match: { text: specificTerms.slice(0, 4).join(" ") },
          },
        ],
      },
      limit: candidateLimit - pointsById.size,
      with_payload: true,
      with_vector: false,
    });
    collectPoints(exactPage.points);
  }

  // 3. Broad fallback using text_any only if we still need more candidates.
  if (pointsById.size < candidateLimit && signals.keywords.length > 0) {
    const joined = signals.keywords.join(" ");
    const broadPage = await qdrantClient.scroll(CODE_COLLECTION, {
      filter: {
        must: baseFilter,
        should: [
          { key: "content", match: { text_any: joined } },
          { key: "filePath", match: { text_any: joined } },
        ],
      },
      limit: candidateLimit - pointsById.size,
      with_payload: true,
      with_vector: false,
    });
    collectPoints(broadPage.points);
  }

  return Array.from(pointsById.values())
    .map((point) => {
      const payload = parseCodeChunkPayload(point.payload);
      if (!payload) {
        return null;
      }

      const lexicalScore = scoreLexicalCandidate(payload, signals);
      if (lexicalScore <= 0) {
        return null;
      }

      return {
        score: lexicalScore,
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
    .filter((item): item is CodeSearchResult => item !== null)
    .sort((a, b) => b.score - a.score || a.filePath.localeCompare(b.filePath) || a.startLine - b.startLine)
    .slice(0, limit);
}
