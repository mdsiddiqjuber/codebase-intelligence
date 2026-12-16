import { getActiveRepositoryGeneration } from "@/services/repository/active-generation";
import { CODE_COLLECTION } from "./collection";
import qdrant from "./qdrant";
import {
  buildRepositoryGenerationFilter,
  extractQuerySignals,
  parseCodeChunkPayload,
  type CodeChunkPayload,
} from "./query-terms";
import type { CodeSearchResult } from "./search";

const CANDIDATE_MULTIPLIER = 3;
const MAX_CANDIDATES = 60;
const MAX_SEGMENT_FALLBACK_CANDIDATES = 100;

const DEFINITION_SYMBOL_TYPES = new Set([
  "function",
  "class",
  "method",
  "interface",
  "type",
  "enum",
]);

export interface SymbolSearchOptions {
  repositoryId: string;
  query: string;
  limit?: number;
  generationId?: string | null;
}

export interface SymbolSearchDeps {
  qdrantClient?: Pick<typeof qdrant, "scroll">;
  getActiveGeneration?: typeof getActiveRepositoryGeneration;
}

export function splitIdentifierSegments(identifier: string): string[] {
  if (!identifier) {
    return [];
  }

  return identifier
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9$]+/)
    .map((segment) => segment.trim().toLowerCase())
    .filter((segment) => segment.length > 0);
}

function scoreSymbolCandidate(
  payload: CodeChunkPayload,
  terms: string[]
): number {
  const symbolLower = payload.symbolName.toLowerCase();
  const segments = splitIdentifierSegments(payload.symbolName);
  let bestScore = 0;

  for (const term of terms) {
    const termLower = term.toLowerCase();
    if (payload.symbolName === term) {
      bestScore = Math.max(bestScore, 12);
    } else if (symbolLower === termLower) {
      bestScore = Math.max(bestScore, 10);
    } else if (symbolLower.startsWith(termLower)) {
      bestScore = Math.max(bestScore, 8);
    } else if (segments.length > 0 && segments[0] === termLower) {
      bestScore = Math.max(bestScore, 8);
    } else if (segments.slice(1).some((segment) => segment === termLower)) {
      bestScore = Math.max(bestScore, 6);
    } else if (segments.some((segment) => segment.startsWith(termLower))) {
      bestScore = Math.max(bestScore, 5);
    }
  }

  if (bestScore === 0) {
    return 0;
  }

  if (DEFINITION_SYMBOL_TYPES.has(payload.symbolType.toLowerCase())) {
    bestScore += 1;
  }

  return bestScore;
}

export async function searchSymbols(
  {
    repositoryId,
    query,
    limit = 5,
    generationId: providedGenerationId,
  }: SymbolSearchOptions,
  deps?: SymbolSearchDeps
): Promise<CodeSearchResult[]> {
  const signals = extractQuerySignals(query);
  const terms =
    signals.identifiers.length > 0 ? signals.identifiers : signals.keywords;

  if (terms.length === 0) {
    return [];
  }

  const getActiveGeneration =
    deps?.getActiveGeneration ?? getActiveRepositoryGeneration;
  const qdrantClient = deps?.qdrantClient ?? qdrant;

  const generationId =
    providedGenerationId !== undefined
      ? providedGenerationId
      : await getActiveGeneration(repositoryId);

  const baseFilter = buildRepositoryGenerationFilter(repositoryId, generationId);
  const candidateLimit = Math.min(limit * CANDIDATE_MULTIPLIER, MAX_CANDIDATES);
  const pointsById = new Map<
    string,
    { id: string | number; payload?: Record<string, unknown> | null }
  >();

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

  // 1. Indexed prefix/exact symbol lookup via Qdrant symbolName text index.
  const indexedPage = await qdrantClient.scroll(CODE_COLLECTION, {
    filter: {
      must: [
        ...baseFilter,
        {
          key: "symbolName",
          match: { text_any: terms.join(" ") },
        },
      ],
    },
    limit: candidateLimit,
    with_payload: true,
    with_vector: false,
  });
  collectPoints(indexedPage.points);

  // 2. Bounded active-generation fallback for CamelCase later segments (e.g.
  // "Chunks" in "flattenChunks"), since Qdrant's prefix tokenizer only indexes
  // prefixes from the start of the identifier.
  if (pointsById.size < limit) {
    const fallbackPage = await qdrantClient.scroll(CODE_COLLECTION, {
      filter: {
        must: baseFilter,
      },
      limit: MAX_SEGMENT_FALLBACK_CANDIDATES,
      with_payload: true,
      with_vector: false,
    });
    collectPoints(fallbackPage.points);
  }

  return Array.from(pointsById.values())
    .map((point) => {
      const payload = parseCodeChunkPayload(point.payload);
      if (!payload) {
        return null;
      }

      const symbolScore = scoreSymbolCandidate(payload, terms);
      if (symbolScore <= 0) {
        return null;
      }

      return {
        score: symbolScore,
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
