import type { CodeSearchResult } from "@/services/vector/search";

export const DEFAULT_RRF_K = 60;

export interface HybridFusionOptions {
  k?: number;
  limit?: number;
  repositoryId?: string;
}

export function getChunkIdentity(chunk: CodeSearchResult): string {
  return [
    chunk.repositoryId,
    chunk.filePath,
    String(chunk.startLine),
    String(chunk.endLine),
    chunk.symbolName,
    chunk.content,
  ].join("\0");
}

function hasMoreCompleteMetadata(
  candidate: CodeSearchResult,
  current: CodeSearchResult
): boolean {
  const candidateHasSymbol = candidate.symbolName.trim().length > 0;
  const currentHasSymbol = current.symbolName.trim().length > 0;
  if (candidateHasSymbol && !currentHasSymbol) {
    return true;
  }

  const candidateHasType = candidate.symbolType.trim().length > 0;
  const currentHasType = current.symbolType.trim().length > 0;
  return candidateHasType && !currentHasType;
}

/** Combine multiple ranked retrieval lists using Reciprocal Rank Fusion (RRF). */
export function fuseHybridResults(
  rankedLists: readonly (readonly CodeSearchResult[])[],
  options?: HybridFusionOptions
): CodeSearchResult[] {
  const k = options?.k ?? DEFAULT_RRF_K;
  if (!Number.isFinite(k) || k <= 0) {
    throw new RangeError("RRF constant k must be a positive finite number");
  }

  const limit = options?.limit;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new RangeError("limit must be a positive integer");
  }

  const expectedRepositoryId = options?.repositoryId;
  const fusedByIdentity = new Map<
    string,
    { item: CodeSearchResult; rrfScore: number; strategyHits: number }
  >();

  for (const list of rankedLists) {
    const seenInList = new Set<string>();
    let rank = 0;

    for (const item of list) {
      if (
        expectedRepositoryId !== undefined &&
        item.repositoryId !== expectedRepositoryId
      ) {
        continue;
      }

      const identity = getChunkIdentity(item);
      if (seenInList.has(identity)) {
        continue;
      }
      seenInList.add(identity);
      rank += 1;

      const contribution = 1 / (k + rank);
      const existing = fusedByIdentity.get(identity);
      if (!existing) {
        fusedByIdentity.set(identity, {
          item,
          rrfScore: contribution,
          strategyHits: 1,
        });
      } else {
        existing.rrfScore += contribution;
        existing.strategyHits += 1;
        if (hasMoreCompleteMetadata(item, existing.item)) {
          existing.item = item;
        }
      }
    }
  }

  const merged = Array.from(fusedByIdentity.values())
    .sort(
      (a, b) =>
        b.rrfScore - a.rrfScore ||
        b.strategyHits - a.strategyHits ||
        a.item.filePath.localeCompare(b.item.filePath) ||
        a.item.startLine - b.item.startLine
    )
    .map(({ item, rrfScore }) => ({
      ...item,
      score: rrfScore,
    }));

  return limit === undefined ? merged : merged.slice(0, limit);
}
