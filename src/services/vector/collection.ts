import qdrant from "./qdrant";

export const CODE_COLLECTION = "code_chunks";

const VECTOR_SIZE = 384;

export async function ensureCodeCollection() {
  const collections = await qdrant.getCollections();

  const exists = collections.collections.some(
    (collection) =>
      collection.name === CODE_COLLECTION
  );

  if (!exists) {
    await qdrant.createCollection(CODE_COLLECTION, {
      vectors: {
        size: VECTOR_SIZE,
        distance: "Cosine",
      },
    });
  }

  await qdrant.createPayloadIndex(
    CODE_COLLECTION,
    {
      field_name: "repositoryId",
      field_schema: "keyword",
    }
  );

  await qdrant.createPayloadIndex(CODE_COLLECTION, {
    field_name: "generationId",
    field_schema: "keyword",
  });

  await qdrant.createPayloadIndex(CODE_COLLECTION, {
    field_name: "symbolName",
    field_schema: {
      type: "text",
      tokenizer: "prefix",
      lowercase: true,
    },
  });

  await qdrant.createPayloadIndex(CODE_COLLECTION, {
    field_name: "filePath",
    field_schema: {
      type: "text",
      tokenizer: "prefix",
      lowercase: true,
    },
  });

  await qdrant.createPayloadIndex(CODE_COLLECTION, {
    field_name: "content",
    field_schema: {
      type: "text",
      tokenizer: "word",
      lowercase: true,
    },
  });

  await qdrant.createPayloadIndex(CODE_COLLECTION, {
    field_name: "symbolType",
    field_schema: "keyword",
  });
}
