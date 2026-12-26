import qdrant from "./qdrant";
import { CODE_COLLECTION } from "./collection";
import { generateEmbeddings } from "./embedding";
import { getActiveRepositoryGeneration } from "@/services/repository/active-generation";
import { withRegisteredRepositoryVectorWrite } from "./repository-vector-write";

import type { CodeChunk } from "@/types/code-chunk";

const EMBEDDING_BATCH_SIZE = 32;
const QDRANT_SCROLL_PAGE_SIZE = 256;
const QDRANT_DELETE_BATCH_SIZE = 256;

export async function indexCodeChunks(
  chunks: CodeChunk[]
): Promise<number> {
  let indexedChunks = 0;

  for (
    let i = 0;
    i < chunks.length;
    i += EMBEDDING_BATCH_SIZE
  ) {
    const batch = chunks.slice(
      i,
      i + EMBEDDING_BATCH_SIZE
    );

    const embeddings = await generateEmbeddings(
      batch.map((chunk) => chunk.content)
    );

    await upsertCodeChunkBatch(batch, embeddings);
    indexedChunks += batch.length;
  }

  return indexedChunks;
}

export async function upsertCodeChunkBatch(
  batch: CodeChunk[],
  embeddings: number[][],
  options?: { beforeRegister?: () => void }
): Promise<void> {
  if (batch.length !== embeddings.length) {
    throw new Error("Each code chunk must have exactly one embedding");
  }
  if (batch.length === 0) return;
  const repositoryId = batch[0].repositoryId;
  if (batch.some((chunk) => chunk.repositoryId !== repositoryId)) {
    throw new Error("A vector write batch must belong to one repository");
  }

    const points = batch.map((chunk, index) => ({
      id: chunk.id,
      vector: embeddings[index],
      payload: {
        repositoryId: chunk.repositoryId,
        ...(chunk.generationId ? { generationId: chunk.generationId } : {}),
        filePath: chunk.filePath,
        language: chunk.language,
        symbolName: chunk.symbolName,
        symbolType: chunk.symbolType,
        content: chunk.content,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
      },
    }));

    options?.beforeRegister?.();
    await withRegisteredRepositoryVectorWrite(repositoryId, () =>
      qdrant.upsert(CODE_COLLECTION, {
        wait: true,
        ordering: "strong",
        timeout: 30,
        points,
      })
    );
}

export async function reindexRepositoryCodeChunks(
  repositoryId: string,
  chunks: CodeChunk[],
  pruneObsolete = true
): Promise<number> {
  const generations = new Set(chunks.map((chunk) => chunk.generationId ?? null));
  if (generations.size > 1) {
    throw new Error("A repository reindex batch cannot contain multiple generations");
  }
  const generationId = generations.values().next().value ?? null;
  const indexedChunks = await indexCodeChunks(chunks);

  if (!pruneObsolete) {
    return indexedChunks;
  }

  await pruneObsoleteRepositoryCodeChunks(
    repositoryId,
    chunks.map((chunk) => chunk.id),
    generationId
  );

  return indexedChunks;
}

export async function pruneObsoleteRepositoryCodeChunks(
  repositoryId: string,
  expectedPointIds: string[],
  generationId: string | null = null
): Promise<void> {
  const activeGenerationId = await getActiveRepositoryGeneration(repositoryId);
  if (
    generationId === activeGenerationId ||
    (generationId === null && activeGenerationId === null)
  ) {
    throw new Error("Cannot prune points from the active repository generation");
  }

  const existingPointIds = await getRepositoryPointIds(repositoryId, generationId);
  const indexedPointIds = new Set(expectedPointIds.map((pointId) => `string:${pointId}`));
  const obsoletePointIds = existingPointIds.filter(
    (pointId) => !indexedPointIds.has(`${typeof pointId}:${pointId}`)
  );

  for (let i = 0; i < obsoletePointIds.length; i += QDRANT_DELETE_BATCH_SIZE) {
    await qdrant.delete(CODE_COLLECTION, {
      points: obsoletePointIds.slice(i, i + QDRANT_DELETE_BATCH_SIZE),
      wait: true,
    });
  }
}

export async function findInvalidRepositoryPointIds(
  repositoryId: string,
  pointsToVerify: { id: string; filePath: string; generationId?: string }[]
): Promise<Set<string>> {
  const invalidIds = new Set<string>();
  for (let i = 0; i < pointsToVerify.length; i += QDRANT_SCROLL_PAGE_SIZE) {
    const expected = pointsToVerify.slice(i, i + QDRANT_SCROLL_PAGE_SIZE);
    const points = await qdrant.retrieve(CODE_COLLECTION, {
      ids: expected.map((point) => point.id),
      with_payload: { include: ["repositoryId", "filePath", "generationId"] },
      with_vector: false,
    });
    const found = new Map(
      points.map((point) => [String(point.id), point.payload])
    );

    for (const expectedPoint of expected) {
      const payload = found.get(expectedPoint.id);
      if (
        !payload ||
        payload.repositoryId !== repositoryId ||
        payload.filePath !== expectedPoint.filePath ||
        payload.generationId !== expectedPoint.generationId
      ) {
        invalidIds.add(expectedPoint.id);
      }
    }
  }

  return invalidIds;
}

export async function deleteRepositoryGeneration(
  repositoryId: string,
  generationId: string | null
): Promise<void> {
  await qdrant.delete(CODE_COLLECTION, {
    filter: {
      must: [
        { key: "repositoryId", match: { value: repositoryId } },
        generationId
          ? { key: "generationId", match: { value: generationId } }
          : { is_empty: { key: "generationId" } },
      ],
    },
    wait: true,
  });
}

export function buildRepositoryDeletionFilter(repositoryId: string) {
  return {
    must: [{ key: "repositoryId", match: { value: repositoryId } }],
  };
}

export async function deleteAllRepositoryCodeChunks(
  repositoryId: string,
  ordering?: "weak" | "medium" | "strong"
): Promise<void> {
  await qdrant.delete(CODE_COLLECTION, {
    filter: buildRepositoryDeletionFilter(repositoryId),
    wait: true,
    ...(ordering ? { ordering } : {}),
  });
}

export async function repositoryHasCodeChunks(repositoryId: string): Promise<boolean> {
  const page = await qdrant.scroll(CODE_COLLECTION, {
    filter: buildRepositoryDeletionFilter(repositoryId),
    limit: 1,
    consistency: "all",
    with_payload: false,
    with_vector: false,
  });
  return page.points.length > 0;
}

async function getRepositoryPointIds(
  repositoryId: string,
  generationId: string | null
): Promise<(string | number)[]> {
  const pointIds: (string | number)[] = [];
  const seenOffsets = new Set<string>();
  let offset: string | number | undefined;

  while (true) {
    const page = await qdrant.scroll(CODE_COLLECTION, {
      filter: {
        must: [
          {
            key: "repositoryId",
            match: { value: repositoryId },
          },
          generationId
            ? { key: "generationId", match: { value: generationId } }
            : { is_empty: { key: "generationId" } },
        ],
      },
      limit: QDRANT_SCROLL_PAGE_SIZE,
      with_payload: false,
      with_vector: false,
      ...(offset === undefined ? {} : { offset }),
    });

    pointIds.push(...page.points.map((point) => point.id));

    const nextOffset = page.next_page_offset;
    if (nextOffset === undefined || nextOffset === null) {
      return pointIds;
    }

    if (typeof nextOffset !== "string" && typeof nextOffset !== "number") {
      throw new Error("Qdrant returned an unsupported scroll offset");
    }

    const offsetKey = `${typeof nextOffset}:${nextOffset}`;
    if (seenOffsets.has(offsetKey)) {
      throw new Error("Qdrant scroll pagination repeated an offset");
    }

    seenOffsets.add(offsetKey);
    offset = nextOffset;
  }
}
