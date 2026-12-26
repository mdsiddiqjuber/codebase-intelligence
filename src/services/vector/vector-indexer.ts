import { generateEmbedding } from "./embedding";
import { upsertCodeChunkBatch } from "./batch-indexer";

import type { CodeChunk } from "@/types/code-chunk";

export async function indexCodeChunk(
  chunk: CodeChunk
) {
  const embedding = await generateEmbedding(
    chunk.content
  );

  await upsertCodeChunkBatch([chunk], [embedding]);
}
