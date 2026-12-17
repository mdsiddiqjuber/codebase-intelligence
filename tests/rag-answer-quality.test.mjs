import assert from "node:assert/strict";
import test from "node:test";

import {
  answerFromContext,
  validateCitationReferences,
} from "../src/services/rag/answer-from-context.ts";
import { buildContext } from "../src/services/rag/context-builder.ts";
import { buildPromptMessages } from "../src/services/rag/prompt-builder.ts";

function makeEmailValidationRetrieval() {
  return {
    query: "Where does the basic email shape check take place?",
    repositoryId: "11c37c9a-f21a-4159-882f-1238c3456886",
    sources: [
      {
        score: 0.03278688524590164,
        repositoryId: "11c37c9a-f21a-4159-882f-1238c3456886",
        filePath: "src/strings/validate.ts",
        language: "typescript",
        symbolName: "hasBasicEmailShape",
        symbolType: "function",
        content: [
          "function hasBasicEmailShape(value: string): boolean {",
          '  const separator = value.indexOf("@");',
          '  return separator > 0 && value.indexOf(".", separator) > separator + 1;',
          "}",
        ].join("\n"),
        startLine: 8,
        endLine: 11,
      },
    ],
  };
}

test("A. relevant evidence available produces grounded answer with normalized [Source 1] citation", async () => {
  const contextBuild = buildContext({ retrieval: makeEmailValidationRetrieval() });

  const result = await answerFromContext(
    contextBuild,
    () => buildPromptMessages(contextBuild),
    async () =>
      "The basic email shape check is implemented in `hasBasicEmailShape` in `src/strings/validate.ts` [Source\u202F1]."
  );

  assert.match(result.answer, /hasBasicEmailShape/);
  assert.match(result.answer, /src\/strings\/validate\.ts/);
  assert.ok(result.answer.includes("[Source 1]"));
  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].symbolName, "hasBasicEmailShape");
});

test("B. genuine insufficient evidence retains deterministic insufficient-evidence behavior", async () => {
  const contextBuild = buildContext({
    retrieval: {
      query: "Where is OAuth PKCE implemented?",
      repositoryId: "11c37c9a-f21a-4159-882f-1238c3456886",
      sources: [],
    },
  });

  const result = await answerFromContext(
    contextBuild,
    () => buildPromptMessages(contextBuild),
    async () => {
      throw new Error("Generator should not be called when no sources exist");
    }
  );

  assert.equal(
    result.answer,
    "I couldn't find relevant repository evidence to answer this question."
  );
  assert.deepEqual(result.sources, []);
});

test("C. valid [Source N] citations including Unicode horizontal spaces survive validation and normalize", () => {
  const sources = [{ index: 1 }, { index: 2 }];

  assert.equal(
    validateCitationReferences("Checked in validate.ts [Source 1].", sources),
    "Checked in validate.ts [Source 1]."
  );
  assert.equal(
    validateCitationReferences("Checked in validate.ts [Source\u202F1].", sources),
    "Checked in validate.ts [Source 1]."
  );
  assert.equal(
    validateCitationReferences("Checked in validate.ts [Source\u00A02].", sources),
    "Checked in validate.ts [Source 2]."
  );
});

test("D. nonexistent source numbers and malformed citation references are rejected", () => {
  const sources = [{ index: 1 }];

  for (const bad of [
    "Answer [Source 2].",
    "Answer [Source 0].",
    "Answer [Source1].",
    "Answer [Source abc].",
    "Answer [Source 1, 2].",
    "Answer [Source 1",
  ]) {
    assert.equal(
      validateCitationReferences(bad, sources),
      null,
      `Expected rejection for: ${bad}`
    );
  }
});

test("E. multiple sources preserve contiguous numbering and valid multi-source citations", async () => {
  const base = makeEmailValidationRetrieval();
  const multiRetrieval = {
    ...base,
    sources: [
      ...base.sources,
      {
        score: 0.016,
        repositoryId: base.repositoryId,
        filePath: "src/utils/guards.ts",
        language: "typescript",
        symbolName: "isNonEmptyString",
        symbolType: "function",
        content:
          'function isNonEmptyString(value: unknown): value is string {\n  return typeof value === "string" && value.trim().length > 0;\n}',
        startLine: 1,
        endLine: 3,
      },
    ],
  };

  const contextBuild = buildContext({ retrieval: multiRetrieval });
  assert.deepEqual(
    contextBuild.sources.map((s) => s.index),
    [1, 2]
  );

  const result = await answerFromContext(
    contextBuild,
    () => buildPromptMessages(contextBuild),
    async () =>
      "Email shape is checked in `hasBasicEmailShape` [Source 1], while string emptiness is checked in `isNonEmptyString` [Source\u202F2]."
  );

  assert.ok(result.answer.includes("[Source 1]"));
  assert.ok(result.answer.includes("[Source 2]"));
  assert.equal(result.sources.length, 2);
});
