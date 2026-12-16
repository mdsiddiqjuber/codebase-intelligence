import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

const srcRootUrl = new URL("../src/", import.meta.url);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") {
      return { url: "data:text/javascript,", shortCircuit: true };
    }

    if (specifier.startsWith("@/")) {
      const target = new URL(`${specifier.slice(2)}.ts`, srcRootUrl);
      if (existsSync(fileURLToPath(target))) {
        return { url: target.href, shortCircuit: true };
      }
    }

    if (
      specifier.startsWith(".") &&
      !specifier.endsWith(".ts") &&
      !specifier.endsWith(".mjs") &&
      !specifier.endsWith(".js")
    ) {
      const resolved = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(resolved))) {
        return { url: resolved.href, shortCircuit: true };
      }
    }

    return nextResolve(specifier, context);
  },
});

const { answerFromContext } = await import(
  "../src/services/rag/answer-from-context.ts"
);
const { buildContext } = await import("../src/services/rag/context-builder.ts");
const { DEFAULT_RRF_K, fuseHybridResults } = await import(
  "../src/services/rag/hybrid-ranker.ts"
);
const { buildPromptMessages } = await import(
  "../src/services/rag/prompt-builder.ts"
);
const { retrieveRelevantCode } = await import(
  "../src/services/rag/retriever.ts"
);
const { searchLexicalCode } = await import(
  "../src/services/vector/lexical-search.ts"
);
const { extractQuerySignals } = await import(
  "../src/services/vector/query-terms.ts"
);
const { searchSymbols } = await import(
  "../src/services/vector/symbol-search.ts"
);

function makeChunk(overrides = {}) {
  return {
    score: 0.5,
    repositoryId: "repo-1",
    filePath: "src/utils/array.ts",
    language: "typescript",
    symbolName: "chunkArray",
    symbolType: "function",
    content: "export function chunkArray<T>(items: T[], size: number): T[][] { return []; }",
    startLine: 1,
    endLine: 3,
    ...overrides,
  };
}

function makeQdrantPoints(chunksWithGeneration) {
  return chunksWithGeneration.map((entry, idx) => ({
    id: `point-${idx}`,
    payload: {
      repositoryId: entry.repositoryId,
      ...(entry.generationId ? { generationId: entry.generationId } : {}),
      filePath: entry.filePath,
      language: entry.language,
      symbolName: entry.symbolName,
      symbolType: entry.symbolType,
      content: entry.content,
      startLine: entry.startLine,
      endLine: entry.endLine,
    },
  }));
}

function filterMockPoints(points, filter) {
  const must = filter?.must ?? [];
  const should = filter?.should ?? [];

  return points.filter((point) => {
    const payload = point.payload ?? {};

    const matchesCondition = (cond) => {
      if (cond.is_empty?.key) {
        return payload[cond.is_empty.key] === undefined || payload[cond.is_empty.key] === null;
      }
      const value = String(payload[cond.key] ?? "");
      if (cond.match?.value !== undefined) {
        return value === String(cond.match.value);
      }
      if (cond.match?.text !== undefined) {
        return value.toLowerCase().includes(String(cond.match.text).toLowerCase());
      }
      if (cond.match?.text_any !== undefined) {
        const tokens = String(cond.match.text_any).toLowerCase().split(/\s+/);
        const lowerVal = value.toLowerCase();
        if (cond.key === "symbolName") {
          // Simulate Qdrant's prefix tokenizer: matches only from start of symbol.
          return tokens.some((token) => token.length > 0 && lowerVal.startsWith(token));
        }
        return tokens.some((token) => token.length > 0 && lowerVal.includes(token));
      }
      return true;
    };

    const mustOk = must.every(matchesCondition);
    const shouldOk = should.length === 0 || should.some(matchesCondition);
    return mustOk && shouldOk;
  });
}

test("1. Exact function-name queries extract identifier and retrieve exact definition", async () => {
  const signals = extractQuerySignals("Where is chunkArray defined?");
  assert.ok(signals.identifiers.includes("chunkArray"));

  const points = makeQdrantPoints([
    makeChunk({
      generationId: "gen-1",
      symbolName: "helperSplit",
      content: "export function helperSplit() { return []; }",
      filePath: "src/utils/split.ts",
    }),
    makeChunk({
      generationId: "gen-1",
      symbolName: "chunkArray",
      content: "export function chunkArray(items, size) { return []; }",
      filePath: "src/utils/array.ts",
    }),
  ]);

  const mockQdrant = {
    async scroll(_collection, params) {
      return {
        points: filterMockPoints(points, params.filter).slice(0, params.limit),
      };
    },
  };

  const results = await searchSymbols(
    { repositoryId: "repo-1", query: "Where is chunkArray defined?", limit: 5, generationId: "gen-1" },
    { qdrantClient: mockQdrant }
  );

  assert.equal(results.length, 1);
  assert.equal(results[0].symbolName, "chunkArray");
  assert.equal(results[0].filePath, "src/utils/array.ts");
});

test("2. Semantic questions where query wording differs from code still succeed via vector retrieval", async () => {
  const semanticChunk = makeChunk({
    filePath: "src/auth/session.ts",
    symbolName: "verifyToken",
    content: "export function verifyToken(jwt: string) { return true; }",
  });

  const result = await retrieveRelevantCode(
    { repositoryId: "repo-1", question: "How does user login validation work?" },
    {
      getActiveGeneration: async () => "gen-1",
      vectorSearch: async () => [{ ...semanticChunk, score: 0.88 }],
      lexicalSearch: async () => [],
      symbolSearch: async () => [],
    }
  );

  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].symbolName, "verifyToken");
});

test("3. File-path searches rank exact/matching file path highest", async () => {
  const points = makeQdrantPoints([
    makeChunk({
      generationId: "gen-1",
      filePath: "src/services/rag/other.ts",
      symbolName: "otherFn",
      content: "export function otherFn() { const topK = 10; }",
    }),
    makeChunk({
      generationId: "gen-1",
      filePath: "src/services/rag/retriever.ts",
      symbolName: "retrieveRelevantCode",
      content: "export function retrieveRelevantCode() { const topK = 5; }",
    }),
  ]);

  const mockQdrant = {
    async scroll(_collection, params) {
      return {
        points: filterMockPoints(points, params.filter).slice(0, params.limit),
      };
    },
  };

  const results = await searchLexicalCode(
    {
      repositoryId: "repo-1",
      query: "How does src/services/rag/retriever.ts handle topK?",
      limit: 5,
      generationId: "gen-1",
    },
    { qdrantClient: mockQdrant }
  );

  assert.equal(results.length, 2);
  assert.equal(results[0].filePath, "src/services/rag/retriever.ts");
});

test("4. Symbol-definition retrieval supports exact and partial symbol matching", async () => {
  const points = makeQdrantPoints([
    makeChunk({
      generationId: "gen-1",
      symbolName: "CodeChunkPayloadHelper",
      symbolType: "function",
      filePath: "src/a.ts",
    }),
    makeChunk({
      generationId: "gen-1",
      symbolName: "CodeChunkPayload",
      symbolType: "interface",
      filePath: "src/b.ts",
    }),
  ]);

  const mockQdrant = {
    async scroll(_collection, params) {
      return {
        points: filterMockPoints(points, params.filter).slice(0, params.limit),
      };
    },
  };

  const results = await searchSymbols(
    { repositoryId: "repo-1", query: "CodeChunkPayload", limit: 5, generationId: "gen-1" },
    { qdrantClient: mockQdrant }
  );

  assert.equal(results.length, 2);
  assert.equal(results[0].symbolName, "CodeChunkPayload");
  assert.equal(results[1].symbolName, "CodeChunkPayloadHelper");
});

test("5 & 6 & 7. Hybrid merging, deduplication, and RRF ranking correctness", () => {
  const chunkA = makeChunk({ symbolName: "alpha", filePath: "src/a.ts", startLine: 1 });
  const chunkB = makeChunk({ symbolName: "beta", filePath: "src/b.ts", startLine: 10 });
  const chunkC = makeChunk({ symbolName: "gamma", filePath: "src/c.ts", startLine: 20 });

  // chunkB appears in all 3 lists; chunkA appears twice in list1 (must dedupe) and once in list2.
  const fused = fuseHybridResults(
    [
      [chunkA, chunkA, chunkB], // vector: rank1=A, rank2=B
      [chunkB, chunkC],         // lexical: rank1=B, rank2=C
      [chunkB],                 // symbol: rank1=B
    ],
    { k: DEFAULT_RRF_K, limit: 3, repositoryId: "repo-1" }
  );

  assert.equal(fused.length, 3);
  assert.equal(fused[0].symbolName, "beta");
  assert.equal(fused[1].symbolName, "alpha");
  assert.equal(fused[2].symbolName, "gamma");

  const expectedBeta =
    1 / (DEFAULT_RRF_K + 2) +
    1 / (DEFAULT_RRF_K + 1) +
    1 / (DEFAULT_RRF_K + 1);
  const expectedAlpha = 1 / (DEFAULT_RRF_K + 1);
  assert.ok(Math.abs(fused[0].score - expectedBeta) < 1e-12);
  assert.ok(Math.abs(fused[1].score - expectedAlpha) < 1e-12);
});

test("8. Repository isolation excludes chunks from other repositories", async () => {
  const ownChunk = makeChunk({ repositoryId: "repo-1", symbolName: "targetFn" });
  const foreignChunk = makeChunk({ repositoryId: "repo-2", symbolName: "targetFn" });

  const result = await retrieveRelevantCode(
    { repositoryId: "repo-1", question: "targetFn" },
    {
      getActiveGeneration: async () => "gen-1",
      vectorSearch: async () => [foreignChunk, ownChunk],
      lexicalSearch: async () => [foreignChunk],
      symbolSearch: async () => [foreignChunk],
    }
  );

  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].repositoryId, "repo-1");
});

test("9. Active-generation isolation filters out retired generations and fetches generation once", async () => {
  const points = makeQdrantPoints([
    makeChunk({
      repositoryId: "repo-1",
      generationId: "gen-retired",
      symbolName: "chunkArray",
      filePath: "src/old.ts",
    }),
    makeChunk({
      repositoryId: "repo-1",
      generationId: "gen-active",
      symbolName: "chunkArray",
      filePath: "src/new.ts",
    }),
  ]);

  let generationCalls = 0;
  const mockQdrant = {
    async scroll(_collection, params) {
      return {
        points: filterMockPoints(points, params.filter).slice(0, params.limit),
      };
    },
  };

  const result = await retrieveRelevantCode(
    { repositoryId: "repo-1", question: "Where is chunkArray defined?" },
    {
      getActiveGeneration: async () => {
        generationCalls += 1;
        return "gen-active";
      },
      vectorSearch: async () => [],
      lexicalSearch: (opts) => searchLexicalCode(opts, { qdrantClient: mockQdrant }),
      symbolSearch: (opts) => searchSymbols(opts, { qdrantClient: mockQdrant }),
    }
  );

  assert.equal(generationCalls, 1);
  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].filePath, "src/new.ts");
});

test("10. Empty results from all strategies return empty sources and insufficient-evidence answer", async () => {
  const retrieval = await retrieveRelevantCode(
    { repositoryId: "repo-1", question: "nonExistentSymbol" },
    {
      getActiveGeneration: async () => null,
      vectorSearch: async () => [],
      lexicalSearch: async () => [],
      symbolSearch: async () => [],
    }
  );

  assert.deepEqual(retrieval.sources, []);

  const context = buildContext({ retrieval });
  const answer = await answerFromContext(
    context,
    () => buildPromptMessages(context),
    async () => {
      throw new Error("LLM should not be called when retrieval is empty");
    }
  );

  assert.match(answer.answer, /couldn't find relevant repository evidence/i);
  assert.deepEqual(answer.sources, []);
});

test("11 & 12. Citation metadata preservation and existing RAG pipeline intact", async () => {
  const chunk = makeChunk({
    filePath: "src/utils/array.ts",
    symbolName: "chunkArray",
    symbolType: "function",
    startLine: 10,
    endLine: 25,
  });

  const retrieval = await retrieveRelevantCode(
    { repositoryId: "repo-1", question: "Where is chunkArray defined?" },
    {
      getActiveGeneration: async () => "gen-1",
      vectorSearch: async () => [{ ...chunk, score: 0.7 }],
      lexicalSearch: async () => [{ ...chunk, score: 6 }],
      symbolSearch: async () => [{ ...chunk, score: 11 }],
    }
  );

  const context = buildContext({ retrieval });
  const answer = await answerFromContext(
    context,
    () => buildPromptMessages(context),
    async () => "chunkArray is defined in [Source 1]."
  );

  assert.equal(answer.answer, "chunkArray is defined in [Source 1].");
  assert.equal(answer.sources.length, 1);
  assert.deepEqual(answer.sources[0], {
    index: 1,
    filePath: "src/utils/array.ts",
    startLine: 10,
    endLine: 25,
    symbolName: "chunkArray",
    symbolType: "function",
    score: retrieval.sources[0].score,
  });
});

test("13. CamelCase-aware symbol retrieval handles exact, prefix, segments, case-insensitivity, no unrelated substrings, and isolation", async () => {
  const points = makeQdrantPoints([
    makeChunk({
      repositoryId: "repo-1",
      generationId: "gen-active",
      symbolName: "flattenChunks",
      symbolType: "function",
      filePath: "src/arrays/chunks.ts",
      startLine: 13,
      endLine: 15,
    }),
    makeChunk({
      repositoryId: "repo-1",
      generationId: "gen-active",
      symbolName: "chunkArray",
      symbolType: "function",
      filePath: "src/arrays/chunks.ts",
      startLine: 1,
      endLine: 11,
    }),
    makeChunk({
      repositoryId: "repo-1",
      generationId: "gen-active",
      symbolName: "authenticateUser",
      symbolType: "function",
      filePath: "src/auth/login.ts",
    }),
    makeChunk({
      repositoryId: "repo-1",
      generationId: "gen-retired",
      symbolName: "retiredChunks",
      symbolType: "function",
      filePath: "src/old/chunks.ts",
    }),
    makeChunk({
      repositoryId: "repo-2",
      generationId: "gen-active",
      symbolName: "foreignChunks",
      symbolType: "function",
      filePath: "src/foreign/chunks.ts",
    }),
  ]);

  const mockQdrant = {
    async scroll(_collection, params) {
      return {
        points: filterMockPoints(points, params.filter).slice(0, params.limit),
      };
    },
  };

  // Exact match
  const exact = await searchSymbols(
    { repositoryId: "repo-1", query: "flattenChunks", limit: 5, generationId: "gen-active" },
    { qdrantClient: mockQdrant }
  );
  assert.equal(exact.length, 1);
  assert.equal(exact[0].symbolName, "flattenChunks");

  // Prefix match (chunkArray ranks #1 via prefix, flattenChunks #2 via CamelCase segment)
  const prefix = await searchSymbols(
    { repositoryId: "repo-1", query: "chunk", limit: 5, generationId: "gen-active" },
    { qdrantClient: mockQdrant }
  );
  assert.equal(prefix.length, 2);
  assert.equal(prefix[0].symbolName, "chunkArray");
  assert.equal(prefix[1].symbolName, "flattenChunks");

  // CamelCase first segment
  const firstSegment = await searchSymbols(
    { repositoryId: "repo-1", query: "flatten", limit: 5, generationId: "gen-active" },
    { qdrantClient: mockQdrant }
  );
  assert.equal(firstSegment.length, 1);
  assert.equal(firstSegment[0].symbolName, "flattenChunks");

  // CamelCase later segment (case-sensitive & case-insensitive) + repo/generation isolation
  const laterSegmentUpper = await searchSymbols(
    { repositoryId: "repo-1", query: "Chunks", limit: 5, generationId: "gen-active" },
    { qdrantClient: mockQdrant }
  );
  assert.equal(laterSegmentUpper.length, 1);
  assert.equal(laterSegmentUpper[0].symbolName, "flattenChunks");
  assert.equal(laterSegmentUpper[0].repositoryId, "repo-1");

  const laterSegmentLower = await searchSymbols(
    { repositoryId: "repo-1", query: "chunks", limit: 5, generationId: "gen-active" },
    { qdrantClient: mockQdrant }
  );
  assert.equal(laterSegmentLower.length, 1);
  assert.equal(laterSegmentLower[0].symbolName, "flattenChunks");

  // Case-insensitive full match
  const caseInsensitive = await searchSymbols(
    { repositoryId: "repo-1", query: "FLATTENCHUNKS", limit: 5, generationId: "gen-active" },
    { qdrantClient: mockQdrant }
  );
  assert.equal(caseInsensitive.length, 1);
  assert.equal(caseInsensitive[0].symbolName, "flattenChunks");

  // No unrelated substring matches ("ten" inside "flattenChunks", "cat" inside "authenticateUser")
  const unrelatedTen = await searchSymbols(
    { repositoryId: "repo-1", query: "ten", limit: 5, generationId: "gen-active" },
    { qdrantClient: mockQdrant }
  );
  assert.equal(unrelatedTen.length, 0);

  const unrelatedCat = await searchSymbols(
    { repositoryId: "repo-1", query: "cat", limit: 5, generationId: "gen-active" },
    { qdrantClient: mockQdrant }
  );
  assert.equal(unrelatedCat.length, 0);
});
