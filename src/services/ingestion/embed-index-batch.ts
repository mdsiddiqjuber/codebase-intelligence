export async function embedAndIndexBatch<TChunk>(
  batch: TChunk[],
  isLeaseLost: () => boolean,
  generateEmbeddings: (contents: string[]) => Promise<number[][]>,
  getContents: (chunks: TChunk[]) => string[],
  indexBatch: (
    chunks: TChunk[],
    embeddings: number[][],
    beforeRegister: () => void
  ) => Promise<void>
): Promise<void> {
  const assertLeaseOwned = () => {
    if (isLeaseLost()) throw new Error("Ingestion lease was lost before vector write registration");
  };

  assertLeaseOwned();
  const embeddings = await generateEmbeddings(getContents(batch));
  assertLeaseOwned();
  await indexBatch(batch, embeddings, assertLeaseOwned);
}
