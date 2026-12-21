import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildImpactExplanationContext } from "../src/services/impact/impact-context-builder.ts";
import {
  explainRepositoryImpact,
  ImpactExplainRequestError,
  ImpactExplanationOutputError,
  parseGeneratedNarrative,
  parseImpactExplainRequest,
} from "../src/services/impact/impact-explanation-service.ts";
import {
  buildImpactPrompt,
  measureSerializedMessages,
} from "../src/services/impact/impact-prompt-builder.ts";
import { buildContext } from "../src/services/rag/context-builder.ts";
import { validateCitationReferences } from "../src/services/rag/answer-from-context.ts";

const REPOSITORY_ID = "11111111-1111-4111-8111-111111111111";
const GENERATION_ID = "22222222-2222-4222-8222-222222222222";
const SYMBOL_UUID = "33333333-3333-4333-8333-333333333333";

function node(id, nodeType, filePath, name = id) {
  return {
    id,
    nodeType,
    name,
    qualifiedName: name,
    filePath,
    startLine: 2,
    endLine: 8,
    metadata: {},
  };
}

const target = node("target", "function", "src/math.ts", "clampNumber");
const middle = node("middle", "function", "src/arrays.ts", "clampNumbers");
const upstream = node("upstream", "function", "src/transform.ts", "transformValues");
const moduleFile = node("module", "file", "src/transform.ts", "transform.ts");
const targetFile = node("target-file", "file", "src/math.ts", "math.ts");
const middleFile = node("middle-file", "file", "src/arrays.ts", "arrays.ts");
const importFile = node("importer", "file", "src/consumer.ts", "consumer.ts");

function edge(id, relationshipType, source, destination) {
  return {
    edgeId: id,
    relationshipType,
    source,
    destination,
    sourceFilePath: source.filePath,
    startLine: 4,
    endLine: 4,
  };
}

function makeAnalysis(overrides = {}) {
  const firstEdge = edge("calls-target", "CALLS", middle, target);
  const nextEdge = edge("calls-middle", "CALLS", upstream, middle);
  const importEdge = edge("imports-arrays", "IMPORTS", importFile, middleFile);
  return {
    repositoryId: REPOSITORY_ID,
    generationId: GENERATION_ID,
    maxDepth: 3,
    resultLimit: 100,
    target: { symbol: target, containingFile: targetFile },
    directImpacts: [{ node: middle, depth: 1, classification: "direct", evidencePaths: [[firstEdge]] }],
    indirectImpacts: [{ node: upstream, depth: 2, classification: "indirect", evidencePaths: [[firstEdge, nextEdge]] }],
    potentialModuleImpacts: [{ node: importFile, depth: 1, classification: "potential-module", evidencePaths: [[importEdge]] }],
    affectedFiles: [
      { filePath: "src/arrays.ts", file: middleFile, depth: 1, classification: "direct", evidencePaths: [[firstEdge]] },
      { filePath: "src/transform.ts", file: moduleFile, depth: 2, classification: "indirect", evidencePaths: [[firstEdge, nextEdge]] },
    ],
    isTruncated: false,
    limitations: ["Static relationships do not prove runtime failure."],
    ...overrides,
  };
}

const codeResult = {
  score: 0.92,
  repositoryId: REPOSITORY_ID,
  filePath: "src/math.ts",
  language: "typescript",
  symbolName: "clampNumber",
  symbolType: "function",
  content: "export function clampNumber(value: number) { return Math.max(0, value); }",
  startLine: 2,
  endLine: 2,
};

function citationSource(index = 1, filePath = codeResult.filePath) {
  return {
    index,
    filePath,
    startLine: 2,
    endLine: 2,
    symbolName: filePath === codeResult.filePath ? "clampNumber" : "clampNumbers",
    symbolType: "function",
    score: 0.92,
  };
}

function makeGraphEvidence(analysis) {
  return {
    target: analysis.target,
    directImpacts: analysis.directImpacts,
    indirectImpacts: analysis.indirectImpacts,
    potentialModuleImpacts: analysis.potentialModuleImpacts,
    affectedFiles: analysis.affectedFiles,
    contextTruncated: false,
    isTruncated: analysis.isTruncated,
    truncationReasons: analysis.truncationReasons ?? [],
    limitations: analysis.limitations,
  };
}

function makeContext(analysis = makeAnalysis(), sources = [citationSource()]) {
  const codeSources = sources.map((source) => ({
    ...codeResult,
    filePath: source.filePath,
    symbolName: source.symbolName,
    startLine: source.startLine,
    endLine: source.endLine,
  }));
  const retrieval = { repositoryId: REPOSITORY_ID, query: "impact", sources: codeSources };
  const built = buildContext({ retrieval, options: { maxContextChars: 10_000 } });
  const records = makeGraphEvidence(analysis);
  const coverage = {
    omittedGraphSymbolIds: [],
    omittedGraphModuleFilePaths: [],
    omittedAffectedFilePaths: [],
    unretrievedSymbolIds: [],
    unretrievedModuleFilePaths: [],
    unretrievedAffectedFilePaths: [],
    omittedRetrievedCodeChunks: [],
  };
  return {
    analysis,
    graphEvidenceRecords: records,
    graphEvidence: JSON.stringify(records),
    retrievedContext: built,
    retrievedSourceBlocks: built.sources.map((source, index) => ({
      source,
      content: singleSourceBlock(codeSources[index], index + 1),
    })),
    maxSerializedChars: 18_000,
    coverage,
    truncationReasons: [],
    limitations: analysis.limitations,
  };
}

function singleSourceBlock(source, index) {
  return buildContext({
    retrieval: { repositoryId: REPOSITORY_ID, query: "impact", sources: [source] },
    options: { maxContextChars: 10_000 },
  }).context.replaceAll("Source 1", `Source ${index}`).replaceAll("End Source 1", `End Source ${index}`);
}

function generatedOutput(overrides = {}) {
  return JSON.stringify({
    inferredConsequences: [
      { explanation: "Array bounds may differ after a change [Source 1].", relatedNodeIds: ["middle"] },
    ],
    suggestedTests: [
      { suggestion: "Test boundary and representative values [Source 1].", relatedNodeIds: ["middle"] },
    ],
    ...overrides,
  });
}

function serviceDeps({ analysis = makeAnalysis(), context, output = generatedOutput(), generate } = {}) {
  return {
    analyze: async () => analysis,
    buildContext: async () => context ?? makeContext(analysis),
    generate: generate ?? (async () => output),
    buildPrompt: buildImpactPrompt,
    validateCitations: validateCitationReferences,
  };
}

test("impact retrieval is bounded, generation-pinned, and allocates queries across categories", async () => {
  const base = makeAnalysis();
  const direct = Array.from({ length: 12 }, (_, index) => ({
    ...base.directImpacts[0],
    node: node(`direct-${index}`, "function", `src/direct-${index}.ts`, `direct${index}`),
  }));
  const indirect = Array.from({ length: 4 }, (_, index) => ({
    ...base.indirectImpacts[0],
    node: node(`indirect-${index}`, "function", `src/indirect-${index}.ts`, `indirect${index}`),
  }));
  const modules = Array.from({ length: 3 }, (_, index) => ({
    ...base.potentialModuleImpacts[0],
    node: node(`module-${index}`, "file", `src/module-${index}.ts`, `module${index}.ts`),
  }));
  const analysis = makeAnalysis({ directImpacts: direct, indirectImpacts: indirect, potentialModuleImpacts: modules });
  const requests = [];
  const result = await buildImpactExplanationContext(analysis, {}, {
    retrieve: async (input, deps) => {
      requests.push({ input, generationId: await deps.getActiveGeneration(input.repositoryId) });
      return { repositoryId: REPOSITORY_ID, query: input.question, sources: [] };
    },
    buildCodeContext: buildContext,
  });

  assert.equal(requests.length, 8);
  assert.ok(requests.every(({ generationId }) => generationId === GENERATION_ID));
  assert.ok(requests.some(({ input }) => input.question.includes("clampNumber")));
  assert.ok(requests.some(({ input }) => input.question.includes("direct0")));
  assert.ok(requests.some(({ input }) => input.question.includes("indirect0")));
  assert.ok(requests.some(({ input }) => input.question.includes("module0.ts")));
  assert.ok(result.coverage.unretrievedSymbolIds.includes("direct-11"));
  assert.ok(result.coverage.unretrievedModuleFilePaths.includes("src/module-2.ts"));
  assert.ok(result.truncationReasons.some((reason) => reason.code === "retrieval-query-limit-reached"));
});

test("graph-context omission is reported separately from graph traversal truncation", async () => {
  const base = makeAnalysis({
    directImpacts: Array.from({ length: 12 }, (_, index) => ({
      ...makeAnalysis().directImpacts[0],
      node: node(`large-${index}`, "function", `src/${"long-path/".repeat(12)}${index}.ts`, "a".repeat(300)),
    })),
  });
  const context = await buildImpactExplanationContext(base, { maxContextChars: 4_000 }, {
    retrieve: async () => ({ repositoryId: REPOSITORY_ID, query: "impact", sources: [] }),
    buildCodeContext: buildContext,
  });

  assert.equal(base.isTruncated, false);
  assert.ok(context.coverage.omittedGraphSymbolIds.length > 0);
  assert.ok(context.truncationReasons.some((reason) => reason.code === "graph-context-records-omitted"));
  assert.equal(context.graphEvidenceRecords.isTruncated, false);
  assert.equal(context.graphEvidenceRecords.contextTruncated, true);
});

test("bounded prompt serializes within its actual character budget and omits graph IDs consistently", () => {
  const analysis = makeAnalysis({
    directImpacts: Array.from({ length: 30 }, (_, index) => ({
      ...makeAnalysis().directImpacts[0],
      node: node(`large-${index}`, "function", `src/${"nested/".repeat(5)}${index}.ts`, `fn${index}`),
    })),
  });
  const context = makeContext(analysis);
  context.maxSerializedChars = 8_000;
  context.retrievedSourceBlocks[0].content += `\n${'"quoted\\text"'.repeat(200)}`;
  const prompt = buildImpactPrompt(context);
  const serializedLength = measureSerializedMessages(prompt.messages);
  const payload = JSON.parse(prompt.messages[1].content);

  assert.ok(serializedLength <= context.maxSerializedChars);
  assert.ok(prompt.context.coverage.omittedGraphSymbolIds.length > 0);
  assert.ok(prompt.context.limitations.some((item) => item.includes("graph evidence was omitted")));
  assert.equal(prompt.context.graphEvidenceRecords.isTruncated, false);
  assert.equal(prompt.context.graphEvidenceRecords.contextTruncated, true);
  assert.ok(!payload.graphEvidence.includes("large-29"));
  assert.ok(!Object.hasOwn(payload, "knownImpactedIds"));
});

test("impact prompt guards against unsupported numerical guarantees and requires grounded test outcomes", () => {
  const prompt = buildImpactPrompt(makeContext());
  const system = prompt.messages.find((message) => message.role === "system").content;

  assert.match(system, /clamping an input does not by itself guarantee that subsequent calculations remain finite/i);
  assert.match(system, /JavaScript, numeric overflow can produce Infinity and does not necessarily throw/i);
  assert.match(system, /Suggested tests must use mathematically valid expected outcomes supported by the supplied source/i);
  assert.match(system, /Every inferred consequence and test suggestion must cite at least one supplied source using \[Source N\]/);
});

test("model output cannot explain an omitted graph record", () => {
  const graph = makeGraphEvidence(makeAnalysis({ indirectImpacts: [] }));
  assert.throws(() => parseGeneratedNarrative(JSON.stringify({
    inferredConsequences: [{ explanation: "unsupported [Source 1]", relatedNodeIds: ["upstream"] }],
    suggestedTests: [],
  }), graph), ImpactExplanationOutputError);
});

test("module records and module-only source are excluded from model evidence", async () => {
  const context = makeContext(makeAnalysis(), [citationSource(1, "src/consumer.ts")]);
  const prompt = buildImpactPrompt(context);
  const payload = JSON.parse(prompt.messages[1].content);

  assert.deepEqual(prompt.context.graphEvidenceRecords.potentialModuleImpacts, []);
  assert.ok(!payload.graphEvidence.includes("consumer.ts"));
  assert.ok(!payload.retrievedContext.includes("consumer.ts"));
  assert.ok(prompt.context.coverage.omittedGraphModuleFilePaths.includes("src/consumer.ts"));
  assert.ok(prompt.context.truncationReasons.some((reason) => reason.code === "module-impact-evidence-excluded"));

  for (const explanation of [
    "consumer calls clampNumber [Source 1]",
    "The importing module depends on the changed function [Source 1]",
    "The consumer now invokes the changed function [Source 1]",
  ]) {
    await assert.rejects(
      explainRepositoryImpact(
        { repositoryId: REPOSITORY_ID, symbolId: target.id },
        serviceDeps({
          output: generatedOutput({
            inferredConsequences: [{ explanation, relatedNodeIds: ["importer"] }],
          }),
        })
      ),
      ImpactExplanationOutputError
    );
  }

  const result = await explainRepositoryImpact(
    { repositoryId: REPOSITORY_ID, symbolId: target.id },
    serviceDeps()
  );
  assert.equal(result.potentialModuleImpacts[0].classification, "potential-module");
  assert.match(result.potentialModuleImpacts[0].explanation, /not use of an impacted symbol/);
  assert.equal(result.potentialModuleImpacts[0].includedInModelContext, false);
  assert.equal(result.confirmedImpacts[0].evidenceType, "structural-graph");
  assert.ok(result.confirmedImpacts[0].explanation.includes("CALLS"));
  assert.equal(result.inferredConsequences.length, 1);
});

test("every citation must be relevant to the target or that item's related symbols", async () => {
  const context = makeContext(makeAnalysis(), [
    citationSource(1, "src/math.ts"),
    citationSource(2, "src/arrays.ts"),
    citationSource(3, "src/unrelated-a.ts"),
    citationSource(4, "src/unrelated-b.ts"),
  ]);
  const execute = (explanation, relatedNodeIds = ["middle"], outputKey = "inferredConsequences") =>
    explainRepositoryImpact(
      { repositoryId: REPOSITORY_ID, symbolId: target.id },
      serviceDeps({
        context,
        output: generatedOutput({
          inferredConsequences: [],
          suggestedTests: [],
          [outputKey]: [{
            [outputKey === "suggestedTests" ? "suggestion" : "explanation"]: explanation,
            relatedNodeIds,
          }],
        }),
      })
    );

  const oneValid = await execute("Supported by target [Source 1].");
  assert.equal(oneValid.inferredConsequences[0].sourceIndexes.length, 1);

  const multipleValid = await execute("Supported by both files [Source 1] [Source 2].");
  assert.deepEqual(multipleValid.inferredConsequences[0].sourceIndexes, [1, 2]);

  for (const explanation of [
    "Supported and unrelated [Source 1] [Source 3].",
    "Only unrelated evidence [Source 3] [Source 4].",
    "Missing source evidence [Source 99].",
  ]) {
    const result = await execute(explanation);
    assert.deepEqual(result.inferredConsequences, []);
    assert.ok(result.limitations.some((item) => item.includes("citations were missing, invalid, or unrelated")));
  }

  const nestedInference = await execute(
    "Mixed nested consequence [Source 1] [Source 3]."
  );
  assert.deepEqual(nestedInference.inferredConsequences, []);

  const nestedSuggestion = await execute(
    "Mixed nested test suggestion [Source 2] [Source 4].",
    ["middle"],
    "suggestedTests"
  );
  assert.deepEqual(nestedSuggestion.suggestedTests, []);
});

test("uncited behavioral claims and uncited test suggestions are discarded", async () => {
  for (const output of [
    generatedOutput({ inferredConsequences: [{ explanation: "The return value changes behavior.", relatedNodeIds: ["middle"] }] }),
    generatedOutput({ suggestedTests: [{ suggestion: "Add a boundary test for negative inputs.", relatedNodeIds: ["middle"] }] }),
  ]) {
    const result = await explainRepositoryImpact(
      { repositoryId: REPOSITORY_ID, symbolId: target.id },
      serviceDeps({ output })
    );
    assert.deepEqual(result.inferredConsequences, []);
    assert.deepEqual(result.suggestedTests, []);
    assert.ok(result.limitations.some((item) => item.includes("citations were missing")));
  }
});

test("multiple narrative items preserve their individual validated citations", async () => {
  const context = makeContext(makeAnalysis(), [
    citationSource(1, "src/math.ts"),
    citationSource(2, "src/arrays.ts"),
  ]);
  const result = await explainRepositoryImpact(
    { repositoryId: REPOSITORY_ID, symbolId: target.id },
    serviceDeps({
      context,
      output: generatedOutput({
        inferredConsequences: [
          { explanation: "The target behavior is defined here [Source 1].", relatedNodeIds: ["middle"] },
          { explanation: "The caller applies the value here [Source 2].", relatedNodeIds: ["middle"] },
        ],
        suggestedTests: [
          { suggestion: "Check the target boundary [Source 1].", relatedNodeIds: ["middle"] },
          { suggestion: "Check the caller's transformation [Source 2].", relatedNodeIds: ["middle"] },
        ],
      }),
    })
  );

  assert.deepEqual(result.inferredConsequences.map((item) => item.sourceIndexes), [[1], [2]]);
  assert.deepEqual(result.suggestedTests.map((item) => item.sourceIndexes), [[1], [2]]);
});

test("impact narratives share one source list while retaining clickable inline citations and limitations", () => {
  const panel = readFileSync(new URL("../src/components/impact/impact-analysis-panel.tsx", import.meta.url), "utf8");
  const citedAnswer = readFileSync(new URL("../src/components/chat/cited-answer.tsx", import.meta.url), "utf8");

  assert.equal((panel.match(/explanation\.sources\.map\(\(source\)/g) ?? []).length, 1);
  assert.equal((panel.match(/showSources=\{false\}/g) ?? []).length, 2);
  assert.match(panel, /onSelectSource=\{setSelectedSource\}/);
  assert.match(panel, /onClick=\{\(\) => setSelectedSource\(source\)\}/);
  assert.match(panel, /<SourceDetailPanel source=\{selectedSource\}/);
  assert.match(citedAnswer, /parseAnswerSegments\(answer, sources\)/);
  assert.match(citedAnswer, /showSources && sources\.length > 0/);
  assert.match(panel, /analysis\?\.limitations/);
  assert.match(panel, /explanation\?\.limitations/);
  assert.match(panel, /Impact coverage is incomplete/);
  assert.match(panel, /graphTruncationReasons\.length > 0/);
  assert.match(panel, /The graph result was truncated/);
  assert.match(panel, /AI explanation context/);
  assert.match(panel, /contextTruncationReasons\.map/);
});

test("graph traversal and AI model-context truncation reasons remain separate in the explanation result", async () => {
  const analysis = makeAnalysis({
    isTruncated: true,
    truncationReasons: [{
      code: "max-depth-reached",
      description: "The maximum traversal depth of 3 prevented following additional dependencies.",
      limit: 3,
    }],
  });
  const context = makeContext(analysis);
  context.truncationReasons = [{
    code: "graph-context-records-omitted",
    description: "Two graph impact records were omitted from AI model context.",
    count: 2,
    limit: 10_800,
  }];
  const result = await explainRepositoryImpact(
    { repositoryId: REPOSITORY_ID, symbolId: target.id },
    serviceDeps({ analysis, context })
  );

  assert.deepEqual(result.graphTruncationReasons.map((reason) => reason.code), ["max-depth-reached"]);
  assert.ok(result.contextTruncationReasons.some((reason) => reason.code === "graph-context-records-omitted"));
  assert.equal(result.isTruncated, true);
});

test("nested malformed or unavailable citations cause safe graph-only output", async () => {
  for (const citation of ["[Source\n99]", "[Source 99]", "[Source99]"]) {
    const result = await explainRepositoryImpact(
      { repositoryId: REPOSITORY_ID, symbolId: target.id },
      serviceDeps({ output: generatedOutput({
        suggestedTests: [{ suggestion: `Test this behavior ${citation}`, relatedNodeIds: ["middle"] }],
      }) })
    );
    assert.deepEqual(result.suggestedTests, []);
    assert.deepEqual(result.inferredConsequences, []);
  }
});

test("shared citation validation accepts horizontal whitespace and rejects newline citations", () => {
  assert.equal(validateCitationReferences("Claim [Source\u202f1].", [citationSource()]), "Claim [Source 1].");
  assert.equal(validateCitationReferences("Claim [Source\n99].", [citationSource()]), null);
  assert.equal(validateCitationReferences("Claim [Source 99].", [citationSource()]), null);
  assert.equal(validateCitationReferences("Ordinary prose without a source mention.", [citationSource()]), "Ordinary prose without a source mention.");
});

test("narrative and related IDs are deduplicated deterministically", () => {
  const graph = makeGraphEvidence(makeAnalysis());
  const narrative = parseGeneratedNarrative(JSON.stringify({
    inferredConsequences: [
      { explanation: " Same [Source 1] ", relatedNodeIds: ["middle", "middle"] },
      { explanation: "same [source 1]", relatedNodeIds: ["middle"] },
    ],
    suggestedTests: [
      { suggestion: "Check limits [Source 1]", relatedNodeIds: ["middle", "middle"] },
      { suggestion: " check   limits [source 1] ", relatedNodeIds: ["middle"] },
    ],
  }), graph);
  assert.equal(narrative.inferredConsequences.length, 1);
  assert.deepEqual(narrative.inferredConsequences[0].relatedNodeIds, ["middle"]);
  assert.equal(narrative.suggestedTests.length, 1);
});

test("request parsing rejects oversized bodies before JSON parsing and rejects extra fields", async () => {
  await assert.rejects(
    parseImpactExplainRequest(new Request("http://local", {
      method: "POST",
      headers: { "content-length": "5000" },
      body: "not-json",
    })),
    (error) => error instanceof ImpactExplainRequestError && error.status === 413
  );
  await assert.rejects(
    parseImpactExplainRequest(new Request("http://local", {
      method: "POST",
      body: JSON.stringify({ symbolId: SYMBOL_UUID, extra: true }),
    })),
    (error) => error instanceof ImpactExplainRequestError && error.status === 400
  );
  await assert.rejects(
    parseImpactExplainRequest(new Request("http://local", { method: "POST", body: "{" })),
    (error) => error instanceof ImpactExplainRequestError && error.status === 400
  );
  assert.deepEqual(await parseImpactExplainRequest(new Request("http://local", {
    method: "POST",
    body: JSON.stringify({ symbolId: SYMBOL_UUID, maxDepth: 3, limit: 100 }),
  })), { symbolId: SYMBOL_UUID, maxDepth: 3, limit: 100 });
});

test("empty code retrieval preserves graph evidence without invoking the model", async () => {
  let generated = false;
  const result = await explainRepositoryImpact(
    { repositoryId: REPOSITORY_ID, symbolId: target.id },
    serviceDeps({
      context: makeContext(makeAnalysis(), []),
      generate: async () => { generated = true; return generatedOutput(); },
    })
  );
  assert.equal(generated, false);
  assert.deepEqual(result.sources, []);
  assert.equal(result.confirmedImpacts.length, 2);
  assert.deepEqual(result.inferredConsequences, []);
});

test("invalid model response fails safely and provider failures propagate", async () => {
  await assert.rejects(
    explainRepositoryImpact(
      { repositoryId: REPOSITORY_ID, symbolId: target.id },
      serviceDeps({ output: "not JSON" })
    ),
    ImpactExplanationOutputError
  );
  const failure = new Error("provider unavailable");
  await assert.rejects(
    explainRepositoryImpact(
      { repositoryId: REPOSITORY_ID, symbolId: target.id },
      serviceDeps({ generate: async () => { throw failure; } })
    ),
    failure
  );
});
