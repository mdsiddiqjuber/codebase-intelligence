import assert from "node:assert/strict";
import test from "node:test";

import { answerFromContext } from "../src/services/rag/answer-from-context.ts";
import { validateCitationReferences } from "../src/services/rag/answer-from-context.ts";
import { buildContext } from "../src/services/rag/context-builder.ts";

function source(overrides = {}) {
  return {
    score: 0.9,
    repositoryId: "repo-1",
    filePath: "src/math.ts",
    language: "typescript",
    symbolName: "add",
    symbolType: "function",
    content: "export function add(a: number, b: number) { return a + b; }",
    startLine: 1,
    endLine: 1,
    ...overrides,
  };
}

function retrieval(sources) {
  return { query: "How does add work?", repositoryId: "repo-1", sources };
}

test("empty context returns an insufficient-evidence answer without invoking generation", async () => {
  let called = false;
  const result = await answerFromContext(
    { query: "unknown", repositoryId: "repo-1", context: "", sources: [] },
    () => {
      throw new Error("Prompt builder should not run for empty context");
    },
    async () => {
      called = true;
      return "should not be generated";
    }
  );

  assert.equal(called, false);
  assert.match(result.answer, /couldn't find relevant repository evidence/i);
  assert.deepEqual(result.sources, []);
});

test("valid citations remain and source metadata is preserved", async () => {
  const citations = [{
    index: 1,
    filePath: "src/math.ts",
    startLine: 1,
    endLine: 1,
    symbolName: "add",
    symbolType: "function",
    score: 0.9,
  }];
  const context = {
    query: "How does add work?",
    repositoryId: "repo-1",
    context: "[Source 1]\nexport function add() {}\n[End Source 1]",
    sources: citations,
  };
  let calls = 0;
  const result = await answerFromContext(context, () => [
    { role: "system", content: "system" },
    { role: "user", content: "user" },
  ], async (messages) => {
    calls += 1;
    assert.equal(messages[0].role, "system");
    assert.equal(messages[1].role, "user");
    return "add returns a sum [Source 1].";
  });

  assert.equal(calls, 1);
  assert.equal(result.answer, "add returns a sum [Source 1].");
  assert.deepEqual(result.sources, citations);
});

test("malformed and unavailable citation-like references invalidate the answer", () => {
  for (const reference of [
    "[Source1]",
    "[Source x]",
    "[Source 0]",
    "[Source 99]",
    "[Source 1",
  ]) {
    assert.equal(
      validateCitationReferences(`Claim ${reference}`, [source({ index: 1 })]),
      null,
      `${reference} should be rejected`
    );
  }
});

test("answer containing an invalid citation is rejected without retaining its claims", async () => {
  const citations = [{
    index: 1,
    filePath: "src/math.ts",
    startLine: 1,
    endLine: 1,
    symbolName: "add",
    symbolType: "function",
    score: 0.9,
  }];
  const result = await answerFromContext(
    {
      query: "How does add work?",
      repositoryId: "repo-1",
      context: "[Source 1]\nexport function add() {}\n[End Source 1]",
      sources: citations,
    },
    () => [
      { role: "system", content: "system" },
      { role: "user", content: "user" },
    ],
    async () => "The helper multiplies values [Source 99]."
  );

  assert.equal(result.answer, "I couldn't find relevant repository evidence to answer this question.");
  assert.deepEqual(result.sources, citations);
});

test("repeated valid citations are preserved", () => {
  const result = validateCitationReferences(
    "The helper is reused [Source 1] in both paths [Source 1].",
    [source({ index: 1 })]
  );

  assert.equal(result, "The helper is reused [Source 1] in both paths [Source 1].");
});

test("answers without citations are left without fabricated citations", () => {
  const result = validateCitationReferences(
    "The function returns the sum of its inputs.",
    [source({ index: 1 })]
  );

  assert.equal(result, "The function returns the sum of its inputs.");
});

test("context deduplication preserves first ranked occurrence and distinct overlaps", () => {
  const first = source();
  const duplicate = source({ score: 0.8 });
  const overlapping = source({
    symbolName: "multiply",
    content: "export function multiply(a: number, b: number) { return a * b; }",
    startLine: 1,
    endLine: 2,
  });
  const result = buildContext({ retrieval: retrieval([first, duplicate, overlapping]) });

  assert.equal(result.sources.length, 2);
  assert.equal(result.sources[0].symbolName, "add");
  assert.equal(result.sources[0].score, 0.9);
  assert.equal(result.sources[1].symbolName, "multiply");
  assert.deepEqual(result.sources.map(({ index }) => index), [1, 2]);
});

test("context budget skips oversized chunks, continues, and keeps citation indexes contiguous", () => {
  const large = source({ content: "x".repeat(2_000) });
  const small = source({
    filePath: "src/small.ts",
    symbolName: "small",
    content: "export const small = true;",
  });
  const smallOnly = buildContext({ retrieval: retrieval([small]) });
  const result = buildContext({
    retrieval: retrieval([large, small]),
    options: { maxContextChars: smallOnly.context.length },
  });

  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].filePath, "src/small.ts");
  assert.equal(result.sources[0].index, 1);
  assert.ok(result.context.length <= smallOnly.context.length);
  assert.ok(result.context.includes(small.content));
  assert.ok(!result.context.includes(large.content));
});

test("context builder rejects non-positive and non-integer budgets", () => {
  assert.throws(
    () => buildContext({ retrieval: retrieval([]), options: { maxContextChars: 0 } }),
    RangeError
  );
  assert.throws(
    () => buildContext({ retrieval: retrieval([]), options: { maxContextChars: 1.5 } }),
    RangeError
  );
});
