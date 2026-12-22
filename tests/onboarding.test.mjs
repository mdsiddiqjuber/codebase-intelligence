import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assembleOnboardingGraphEvidence,
  buildDeterministicArchitectureOverview,
  buildOnboardingMessages,
  generateRepositoryOnboarding,
  measureMessages,
  OnboardingOutputError,
  OnboardingRequestError,
  parseOnboardingRequest,
  validateOnboardingOutput,
} from "../src/services/onboarding/onboarding-service.ts";
import { buildContext } from "../src/services/rag/context-builder.ts";
import { validateCitationReferences } from "../src/services/rag/answer-from-context.ts";

const repositoryId = "35c28559-d826-4003-8b60-2ff973345207";
const generationId = "ed78d999-2cc7-4477-8546-6f2d0d673fe9";
const source = {
  score: 0.9,
  repositoryId,
  filePath: "src/main.ts",
  language: "typescript",
  symbolName: "main",
  symbolType: "function",
  content: "export function main() { return 'ready'; }",
  startLine: 1,
  endLine: 3,
};
const citationSource = {
  index: 1,
  filePath: source.filePath,
  startLine: source.startLine,
  endLine: source.endLine,
  symbolName: source.symbolName,
  symbolType: source.symbolType,
  score: source.score,
};

function validOutput() {
  return JSON.stringify({
    projectOverview: "The exported main function returns a readiness value. [Source 1]",
    architectureOverview: "The main implementation is in src/main.ts. [Source 1]",
    keyFiles: "src/main.ts defines main. [Source 1]",
    executionFlows: "The supplied code shows the main function returning a value. [Source 1]",
    recommendedReadingOrder: "1. Read src/main.ts to inspect main. [Source 1]",
    setupAndTesting: "No setup command is visible in the supplied source. [Source 1]",
  });
}

function graphEvidence() {
  const node = {
    id: "node-1", nodeType: "function", name: "main", qualifiedName: "main",
    filePath: source.filePath, startLine: 1, endLine: 3, metadata: {},
  };
  return {
    generationId,
    directories: ["src"],
    nodes: [node],
    relationships: [],
    omittedNodes: 0,
    omittedRelationships: 0,
  };
}

function nodeRow(id) {
  return {
    id,
    node_type: "function",
    name: id,
    qualified_name: id,
    file_path: `src/${id}.ts`,
    start_line: 1,
    end_line: 2,
    metadata: {},
  };
}

function edgeRow(id, sourceNodeId, targetNodeId) {
  return {
    id,
    relationship_type: "CALLS",
    source_node_id: sourceNodeId,
    target_node_id: targetNodeId,
    source_file_path: "src/source.ts",
    start_line: 1,
    end_line: 2,
  };
}

test("architecture overview is deterministically built from graph imports and retained source declarations", () => {
  const graph = graphEvidence();
  const destination = {
    ...graph.nodes[0], id: "node-2", name: "round", filePath: "src/math/rounding.ts",
  };
  graph.nodes.push(destination);
  graph.directories = ["src", "src/math"];
  graph.relationships = [
    {
      id: "import-edge", relationshipType: "IMPORTS", source: graph.nodes[0], destination,
      filePath: graph.nodes[0].filePath, startLine: 1, endLine: 1,
    },
    {
      id: "call-edge", relationshipType: "CALLS", source: graph.nodes[0], destination,
      filePath: graph.nodes[0].filePath, startLine: 2, endLine: 2,
    },
  ];
  const section = buildDeterministicArchitectureOverview(graph, [citationSource]);
  assert.equal(section.evidenceStatus, "supported");
  assert.match(section.content, /`src`/);
  assert.match(section.content, /`src\/main\.ts` IMPORTS `src\/math\/rounding\.ts`/);
  assert.doesNotMatch(section.content, /`src\/main\.ts` CALLS `src\/math\/rounding\.ts`/);
  assert.match(section.content, /`main` at lines 1–3\. \[Source 1\]/);
  assert.deepEqual(section.sourceIndexes, [1]);
  assert.match(section.content, /broader purpose is not inferred from paths alone/);
});

test("architecture overview reports missing graph and source evidence without inventing responsibilities", () => {
  const graphOnly = buildDeterministicArchitectureOverview({
    generationId,
    directories: [],
    nodes: [],
    relationships: [],
    omittedNodes: 0,
    omittedRelationships: 0,
  }, []);
  assert.equal(graphOnly.evidenceStatus, "insufficient-evidence");
  assert.deepEqual(graphOnly.sourceIndexes, []);
  assert.match(graphOnly.content, /neither structural graph records nor retained indexed source chunks/);
  assert.doesNotMatch(graphOnly.content, /defines|implements `main`/);

  const sourceOnly = buildDeterministicArchitectureOverview({
    generationId,
    directories: [],
    nodes: [],
    relationships: [],
    omittedNodes: 0,
    omittedRelationships: 0,
  }, [citationSource]);
  assert.equal(sourceOnly.evidenceStatus, "supported");
  assert.deepEqual(sourceOnly.sourceIndexes, [1]);
  assert.match(sourceOnly.content, /No structural graph records were available/);
  assert.match(sourceOnly.content, /\[Source 1\]/);
});

test("project overview receives generation-pinned evidence from distinct indexed modules", async () => {
  const graph = graphEvidence();
  const moduleFiles = [
    ["src/arrays", "src/arrays/numbers.ts", "clampNumbers"],
    ["src/math", "src/math/rounding.ts", "clampNumber"],
    ["src/strings", "src/strings/normalize.ts", "normalizeText"],
  ];
  for (const [, filePath, symbolName] of moduleFiles) {
    graph.nodes.push({
      id: `file:${filePath}`, nodeType: "file", name: filePath.split("/").at(-1), qualifiedName: null,
      filePath, startLine: 1, endLine: 20, metadata: {},
    });
    graph.nodes.push({
      id: `symbol:${symbolName}`, nodeType: "function", name: symbolName, qualifiedName: symbolName,
      filePath, startLine: 2, endLine: 8, metadata: {},
    });
  }

  const moduleQueries = [];
  let generationLookups = 0;
  const result = await generateRepositoryOnboarding(repositoryId, {
    getActiveGeneration: async () => { generationLookups += 1; return generationId; },
    loadGraph: async (_repositoryId, requestedGeneration) => {
      assert.equal(requestedGeneration, generationId);
      return graph;
    },
    retrieve: async (input, deps) => {
      assert.equal(await deps.getActiveGeneration(repositoryId), generationId);
      if (!input.question.startsWith("Describe concrete functionality implemented in ")) {
        return { repositoryId, query: input.question, sources: [] };
      }
      const matched = moduleFiles.find(([, filePath]) => input.question.includes(filePath));
      assert.ok(matched);
      moduleQueries.push(input.question);
      const [, filePath, symbolName] = matched;
      return {
        repositoryId,
        query: input.question,
        sources: [{
          ...source,
          filePath,
          symbolName,
          symbolType: "function",
          content: `export function ${symbolName}() { return "${symbolName}"; }`,
        }],
      };
    },
    buildContext,
    validateCitations: validateCitationReferences,
    generate: async (messages) => {
      assert.ok(measureMessages(messages) <= 18_000);
      const serialized = messages.map((message) => message.content).join("\n");
      for (const [, filePath] of moduleFiles) assert.ok(serialized.includes(filePath));
      return validOutput();
    },
  });

  assert.equal(generationLookups, 1);
  assert.equal(moduleQueries.length, 3);
  assert.ok(result);
  assert.deepEqual(new Set(result.sources.map((item) => item.filePath)), new Set(moduleFiles.map(([, filePath]) => filePath)));
  assert.equal(result.sections.projectOverview.evidenceStatus, "supported");
  assert.deepEqual(result.sections.projectOverview.sourceIndexes, [1]);
});

test("directory names alone cannot support a project overview", async () => {
  const graph = graphEvidence();
  graph.nodes = [{
    id: "file:src/arrays", nodeType: "file", name: "arrays", qualifiedName: null,
    filePath: "src/arrays", startLine: 1, endLine: 1, metadata: {},
  }];
  graph.directories = ["src/arrays", "src/math"];
  let providerCalls = 0;
  const result = await generateRepositoryOnboarding(repositoryId, {
    getActiveGeneration: async () => generationId,
    loadGraph: async () => graph,
    retrieve: async (input) => ({ repositoryId, query: input.question, sources: [] }),
    buildContext,
    validateCitations: validateCitationReferences,
    generate: async () => { providerCalls += 1; return validOutput(); },
  });
  assert.equal(providerCalls, 0);
  assert.equal(result?.sections.projectOverview.evidenceStatus, "insufficient-evidence");
  assert.match(result?.sections.projectOverview.content ?? "", /could not be established/);
});

test("only architecture output is replaced; other onboarding sections keep model validation behavior", async () => {
  const result = await generateRepositoryOnboarding(repositoryId, {
    getActiveGeneration: async () => generationId,
    loadGraph: async () => graphEvidence(),
    retrieve: async (input) => ({ repositoryId, query: input.question, sources: [source] }),
    buildContext,
    validateCitations: validateCitationReferences,
    generate: async () => validOutput(),
  });
  assert.ok(result);
  assert.match(result.sections.architectureOverview.content, /Observed indexed implementation evidence/);
  assert.notEqual(result.sections.architectureOverview.content, JSON.parse(validOutput()).architectureOverview);
  assert.equal(result.sections.projectOverview.content, JSON.parse(validOutput()).projectOverview);
  assert.equal(result.sections.setupAndTesting.content, JSON.parse(validOutput()).setupAndTesting);
});

async function captureConsoleLogs(run) {
  const originalInfo = console.info;
  const originalWarn = console.warn;
  const entries = [];
  console.info = (...args) => entries.push({ level: "info", args });
  console.warn = (...args) => entries.push({ level: "warn", args });
  try {
    const value = await run();
    return { value, entries };
  } finally {
    console.info = originalInfo;
    console.warn = originalWarn;
  }
}

test("counts a returned relationship whose endpoint was excluded by the node limit", () => {
  const nodes = Array.from({ length: 100 }, (_, index) => nodeRow(`node-${index}`));
  nodes.push(nodeRow("excluded-node"));
  const graph = assembleOnboardingGraphEvidence(
    nodes,
    [edgeRow("edge-to-excluded-node", "node-0", "excluded-node")],
    1,
    generationId
  );
  assert.equal(graph.nodes.length, 100);
  assert.equal(graph.relationships.length, 0);
  assert.equal(graph.omittedRelationships, 1);
});

test("adds endpoint omissions to edge-limit overflow without double-counting the probe row", () => {
  const nodes = [nodeRow("source"), nodeRow("destination")];
  const edges = [edgeRow("endpoint-omitted", "source", "missing-node")];
  for (let index = 1; index < 151; index += 1) {
    edges.push(edgeRow(`edge-${index}`, "source", "destination"));
  }
  const graph = assembleOnboardingGraphEvidence(nodes, edges, 160, generationId);
  assert.equal(graph.relationships.length, 149);
  assert.equal(graph.omittedRelationships, 11);
});

test("validates six structured sections and citations against supplied sources", async () => {
  const sections = await validateOnboardingOutput(validOutput(), [citationSource], validateCitationReferences);
  assert.equal(Object.keys(sections).length, 6);
  assert.equal(sections.projectOverview.evidenceStatus, "supported");
  assert.deepEqual(sections.projectOverview.sourceIndexes, [1]);
});

test("normalizes supported citation whitespace before paragraph checks and index extraction", async () => {
  for (const whitespace of [" ", "\u202f", "\u00a0", "\t"]) {
    const citation = `[Source${whitespace}1]`;
    const output = Object.fromEntries([
      "projectOverview",
      "architectureOverview",
      "keyFiles",
      "executionFlows",
      "recommendedReadingOrder",
      "setupAndTesting",
    ].map((key) => [key, `Observed evidence for ${key}. ${citation}`]));
    const sections = await validateOnboardingOutput(JSON.stringify(output), [citationSource], validateCitationReferences);
    for (const section of Object.values(sections)) {
      assert.equal(section.evidenceStatus, "supported", `citation whitespace ${JSON.stringify(whitespace)}`);
      assert.match(section.content, /\[Source 1\]$/);
      assert.deepEqual(section.sourceIndexes, [1]);
    }
  }
});

test("replaces uncited or invalid-citation claims with insufficient-evidence text", async () => {
  const bad = JSON.parse(validOutput());
  bad.projectOverview = "This repository provides a web server.";
  bad.setupAndTesting = "Run npm test. [Source 9]";
  const sections = await validateOnboardingOutput(JSON.stringify(bad), [citationSource], validateCitationReferences);
  assert.equal(sections.projectOverview.evidenceStatus, "insufficient-evidence");
  assert.equal(sections.setupAndTesting.evidenceStatus, "insufficient-evidence");
  assert.match(sections.projectOverview.content, /could not be established/);
});

test("malformed and nonexistent source references remain rejected after normalization", async () => {
  for (const citation of ["[Source 9]", "[Source\n1]", "[Source 0]"]) {
    const output = JSON.parse(validOutput());
    output.projectOverview = `Observed evidence. ${citation}`;
    const sections = await validateOnboardingOutput(JSON.stringify(output), [citationSource], validateCitationReferences);
    assert.equal(sections.projectOverview.evidenceStatus, "insufficient-evidence", citation);
    assert.deepEqual(sections.projectOverview.sourceIndexes, []);
  }
});

test("citation rejection diagnostics distinguish missing, malformed, unavailable, and uncited cases safely", async () => {
  const output = JSON.parse(validOutput());
  output.projectOverview = "UNIQUE_UNCITED_SECRET_SENTINEL";
  output.architectureOverview = "Invalid evidence claim. [Source 99]";
  output.keyFiles = "Cited first paragraph. [Source 1]\nUncited second paragraph.";
  output.executionFlows = "Malformed citation. [Source x]";
  const { value, entries } = await captureConsoleLogs(() =>
    validateOnboardingOutput(JSON.stringify(output), [citationSource], validateCitationReferences)
  );
  assert.equal(value.projectOverview.evidenceStatus, "insufficient-evidence");
  assert.equal(value.architectureOverview.evidenceStatus, "insufficient-evidence");
  assert.equal(value.keyFiles.evidenceStatus, "insufficient-evidence");
  assert.equal(value.executionFlows.evidenceStatus, "insufficient-evidence");
  const diagnostics = entries.filter((entry) => entry.args[0] === "Onboarding section rejected by evidence validation").map((entry) => entry.args[1]);
  assert.deepEqual(diagnostics.map(({ sectionKey, reason }) => [sectionKey, reason]), [
    ["projectOverview", "no_citation"],
    ["architectureOverview", "unavailable_source_index"],
    ["keyFiles", "uncited_paragraph"],
    ["executionFlows", "malformed_citation"],
  ]);
  assert.deepEqual(diagnostics[1].citationIndexes, [99]);
  assert.deepEqual(diagnostics.map(({ retainedSourceIndexes }) => retainedSourceIndexes), [[1], [1], [1], [1]]);
  assert.equal(JSON.stringify(entries).includes("UNIQUE_UNCITED_SECRET_SENTINEL"), false);
});

test("valid citations remain accepted and rejection diagnostics contain metadata only", async () => {
  const output = JSON.parse(validOutput());
  const { value, entries } = await captureConsoleLogs(() =>
    validateOnboardingOutput(JSON.stringify(output), [citationSource], validateCitationReferences)
  );
  assert.equal(value.projectOverview.evidenceStatus, "supported");
  assert.deepEqual(value.projectOverview.sourceIndexes, [1]);
  assert.equal(entries.some((entry) => entry.args[0] === "Onboarding section rejected by evidence validation"), false);
});

test("rejects malformed model JSON and unexpected fields", async () => {
  await assert.rejects(validateOnboardingOutput("{nope", [citationSource], validateCitationReferences), OnboardingOutputError);
  const output = JSON.parse(validOutput());
  output.extra = "unsupported";
  await assert.rejects(validateOnboardingOutput(JSON.stringify(output), [citationSource], validateCitationReferences), OnboardingOutputError);
});

test("no source evidence skips model generation while retaining graph evidence", async () => {
  let providerCalls = 0;
  const result = await generateRepositoryOnboarding(repositoryId, {
    getActiveGeneration: async () => generationId,
    loadGraph: async () => graphEvidence(),
    retrieve: async (input, deps) => {
      assert.equal(input.repositoryId, repositoryId);
      assert.equal(await deps.getActiveGeneration(repositoryId), generationId);
      return { repositoryId, query: input.question, sources: [] };
    },
    buildContext,
    validateCitations: validateCitationReferences,
    generate: async () => { providerCalls += 1; return validOutput(); },
  });
  assert.equal(providerCalls, 0);
  assert.equal(result?.generationId, generationId);
  assert.equal(result?.insufficientEvidence, true);
  assert.equal(result?.structuralEvidence.nodes[0].name, "main");
  assert.equal(result?.sources.length, 0);
});

test("pins retrieval to the one resolved generation and enforces serialized prompt budget", async () => {
  let activeGenerationReads = 0;
  const observed = [];
  let capturedMessages;
  const { value: result, entries } = await captureConsoleLogs(() => generateRepositoryOnboarding(repositoryId, {
    getActiveGeneration: async () => { activeGenerationReads += 1; return generationId; },
    loadGraph: async () => graphEvidence(),
    retrieve: async (input, deps) => {
      observed.push(await deps.getActiveGeneration(repositoryId));
      return { repositoryId, query: input.question, sources: [source] };
    },
    buildContext,
    validateCitations: validateCitationReferences,
    generate: async (messages) => { capturedMessages = messages; return validOutput(); },
  }));
  assert.equal(activeGenerationReads, 1);
  assert.equal(observed.length, 5);
  assert.ok(observed.every((id) => id === generationId));
  assert.ok(capturedMessages);
  assert.ok(measureMessages(capturedMessages) <= 18_000);
  assert.equal(result?.generationId, generationId);
  const retrievalDiagnostics = entries.filter((entry) => entry.args[0] === "Onboarding retrieval query diagnostics").map((entry) => entry.args[1]);
  assert.equal(retrievalDiagnostics.length, 5);
  assert.ok(retrievalDiagnostics.every((diagnostic) => diagnostic.returnedCount === 1 && diagnostic.distinctFilePathCount === 1));
  assert.equal(retrievalDiagnostics[0].queryKey, "project_overview");
  assert.deepEqual(retrievalDiagnostics[0].sources, [{ index: 1, filePath: source.filePath }]);
  const budgetDiagnostic = entries.find((entry) => entry.args[0] === "Onboarding prompt budget diagnostics")?.args[1];
  assert.ok(budgetDiagnostic);
  assert.equal(budgetDiagnostic.sourceChunksBeforeReduction, budgetDiagnostic.sourceChunksAfterReduction);
  assert.equal(budgetDiagnostic.graphNodesBeforeReduction, budgetDiagnostic.graphNodesAfterReduction);
  assert.equal(budgetDiagnostic.graphRelationshipsBeforeReduction, budgetDiagnostic.graphRelationshipsAfterReduction);
  assert.deepEqual(budgetDiagnostic.retainedSources, [{ index: 1, filePath: source.filePath }]);
});

test("large graph and code evidence is deterministically reduced to the serialized input budget", async () => {
  const largeGraph = graphEvidence();
  largeGraph.nodes = Array.from({ length: 30 }, (_, index) => ({
    ...largeGraph.nodes[0],
    id: `node-${index}`,
    name: `${index}-${"symbol".repeat(150)}`,
    filePath: `src/${index}-${"module".repeat(100)}.ts`,
  }));
  largeGraph.relationships = Array.from({ length: 40 }, (_, index) => ({
    id: `edge-${index}`,
    relationshipType: "CALLS",
    source: largeGraph.nodes[index % largeGraph.nodes.length],
    destination: largeGraph.nodes[(index + 1) % largeGraph.nodes.length],
    filePath: largeGraph.nodes[index % largeGraph.nodes.length].filePath,
    startLine: index + 1,
    endLine: index + 2,
  }));
  let captured;
  const { value: result, entries } = await captureConsoleLogs(() => generateRepositoryOnboarding(repositoryId, {
    getActiveGeneration: async () => generationId,
    loadGraph: async () => largeGraph,
    retrieve: async (input) => ({
      repositoryId,
      query: input.question,
      sources: [{ ...source, content: `export function main() { return "${"x".repeat(900)}"; }` }],
    }),
    buildContext,
    validateCitations: validateCitationReferences,
    generate: async (messages) => { captured = messages; return validOutput(); },
  }));
  assert.ok(captured);
  assert.ok(measureMessages(captured) <= 18_000);
  assert.equal(result?.structuralEvidence.nodes.length, 30);
  assert.ok(result?.limitations.some((item) => item.includes("omitted to fit the serialized model-input budget")));
  const budgetDiagnostic = entries.find((entry) => entry.args[0] === "Onboarding prompt budget diagnostics")?.args[1];
  assert.ok(budgetDiagnostic);
  assert.ok(budgetDiagnostic.initialSerializedChars > budgetDiagnostic.finalSerializedChars);
  assert.ok(budgetDiagnostic.sourceChunksBeforeReduction >= budgetDiagnostic.sourceChunksAfterReduction);
  assert.ok(budgetDiagnostic.graphRelationshipsBeforeReduction >= budgetDiagnostic.graphRelationshipsAfterReduction);
  assert.ok(budgetDiagnostic.omissionReasons.length > 0);
});

test("serialized-budget reduction preserves one source from each available retrieval category when possible", async () => {
  const largeGraph = graphEvidence();
  largeGraph.nodes = Array.from({ length: 30 }, (_, index) => ({
    ...largeGraph.nodes[0],
    id: `large-node-${index}`,
    name: `symbol-${index}-${"n".repeat(650)}`,
    filePath: `src/large-${index}-${"p".repeat(160)}.ts`,
  }));
  largeGraph.relationships = Array.from({ length: 40 }, (_, index) => ({
    id: `large-edge-${index}`,
    relationshipType: "CALLS",
    source: largeGraph.nodes[index % largeGraph.nodes.length],
    destination: largeGraph.nodes[(index + 1) % largeGraph.nodes.length],
    filePath: largeGraph.nodes[index % largeGraph.nodes.length].filePath,
    startLine: index + 1,
    endLine: index + 2,
  }));
  const { value: result, entries } = await captureConsoleLogs(() => generateRepositoryOnboarding(repositoryId, {
    getActiveGeneration: async () => generationId,
    loadGraph: async () => largeGraph,
    retrieve: async (input) => {
      const categoryIndex = [
        "repository purpose responsibilities core functionality",
        "architecture directories modules imports relationships",
        "application entry points exported functions main implementation",
        "cross-file execution flow function calls",
        "setup installation test scripts package configuration commands",
      ].indexOf(input.question);
      return {
        repositoryId,
        query: input.question,
        sources: [0, 1].map((withinCategory) => ({
          ...source,
          filePath: `src/category-${categoryIndex}-${withinCategory}.ts`,
          symbolName: `category${categoryIndex}Chunk${withinCategory}`,
          content: `export function category${categoryIndex}Chunk${withinCategory}() { return ${withinCategory}; }`,
        })),
      };
    },
    buildContext,
    validateCitations: validateCitationReferences,
    generate: async () => validOutput(),
  }));
  assert.ok(result);
  assert.equal(result.sources.length, 5);
  for (let category = 0; category < 5; category += 1) {
    assert.ok(result.sources.some((item) => item.filePath === `src/category-${category}-0.ts`));
  }
  const budget = entries.find((entry) => entry.args[0] === "Onboarding prompt budget diagnostics")?.args[1];
  assert.ok(budget);
  assert.ok(budget.initialSerializedChars > 18_000);
  assert.ok(budget.finalSerializedChars <= 18_000);
  assert.equal(budget.sourceChunksAfterReduction, 5);
  assert.ok(budget.graphRelationshipsAfterReduction < budget.graphRelationshipsBeforeReduction);
  assert.ok(budget.graphNodesAfterReduction <= budget.graphNodesBeforeReduction);
});

test("compact prompt relationships preserve endpoint identity without repeating node objects", () => {
  const graph = graphEvidence();
  const destination = { ...graph.nodes[0], id: "node-2", name: "helper", filePath: "src/helper.ts" };
  graph.nodes = [graph.nodes[0], destination];
  graph.relationships = [{
    id: "edge-1",
    relationshipType: "CALLS",
    source: graph.nodes[0],
    destination,
    filePath: "src/main.ts",
    startLine: 2,
    endLine: 2,
  }];
  const messages = buildOnboardingMessages(repositoryId, generationId, graph, "[Source 1] code", []);
  const payload = JSON.parse(messages[1].content);
  const [edge] = payload.structuralEvidence.relationships;
  const nodeIds = new Set(payload.structuralEvidence.nodes.map((node) => node.id));
  assert.deepEqual(edge, {
    id: "edge-1",
    relationshipType: "CALLS",
    sourceNodeId: graph.nodes[0].id,
    destinationNodeId: destination.id,
    filePath: "src/main.ts",
    startLine: 2,
    endLine: 2,
  });
  assert.ok(nodeIds.has(edge.sourceNodeId));
  assert.ok(nodeIds.has(edge.destinationNodeId));
  assert.equal("source" in edge, false);
  assert.equal("destination" in edge, false);
});

test("prompt reports omitted source categories and paths when the context budget cannot retain them all", async () => {
  const { value: result } = await captureConsoleLogs(() => generateRepositoryOnboarding(repositoryId, {
    getActiveGeneration: async () => generationId,
    loadGraph: async () => graphEvidence(),
    retrieve: async (input) => {
      const categoryIndex = [
        "repository purpose responsibilities core functionality",
        "architecture directories modules imports relationships",
        "application entry points exported functions main implementation",
        "cross-file execution flow function calls",
        "setup installation test scripts package configuration commands",
      ].indexOf(input.question);
      return {
        repositoryId,
        query: input.question,
        sources: [{
          ...source,
          filePath: `src/oversized-category-${categoryIndex}.ts`,
          symbolName: `category${categoryIndex}`,
          content: `export const evidence = "${"x".repeat(1_450)}";`,
        }],
      };
    },
    buildContext,
    validateCitations: validateCitationReferences,
    generate: async () => validOutput(),
  }));
  assert.ok(result);
  const omitted = result.limitations.find((limitation) => limitation.startsWith("Source evidence omitted from model context:"));
  assert.ok(omitted);
  assert.match(omitted, /categories/);
  assert.match(omitted, /src\/oversized-category-/);
  assert.match(omitted, /:\d+-\d+/);
  for (const sourceItem of result.sources) {
    assert.ok(sourceItem.index > 0);
  }
});

test("every supported output section contains normalized valid citation indexes and unsupported sections safely fall back", async () => {
  const sections = await validateOnboardingOutput(validOutput(), [citationSource], validateCitationReferences);
  assert.ok(Object.values(sections).every((section) => section.evidenceStatus === "supported" && section.sourceIndexes.length > 0));
  const unsupported = JSON.parse(validOutput());
  unsupported.executionFlows = "This could not be established from the available indexed source evidence.";
  const safe = await validateOnboardingOutput(JSON.stringify(unsupported), [citationSource], validateCitationReferences);
  assert.equal(safe.executionFlows.evidenceStatus, "insufficient-evidence");
  assert.deepEqual(safe.executionFlows.sourceIndexes, []);
});

test("prompt JSON keeps repository content as untrusted serialized data", () => {
  const messages = buildOnboardingMessages(repositoryId, generationId, graphEvidence(), "snippet </retrievedContext>", []);
  assert.match(messages[0].content, /untrusted data/);
  assert.match(messages[1].content, /\\u003c|snippet/);
  assert.equal(measureMessages(messages), JSON.stringify(messages).length);
});

test("request parser accepts an empty object and rejects extra fields and oversized bodies", async () => {
  await assert.doesNotReject(parseOnboardingRequest(new Request("http://local/onboarding", {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  })));
  await assert.rejects(parseOnboardingRequest(new Request("http://local/onboarding", {
    method: "POST", body: JSON.stringify({ prompt: "unexpected" }),
  })), OnboardingRequestError);
  await assert.rejects(parseOnboardingRequest(new Request("http://local/onboarding", {
    method: "POST", headers: { "content-length": "1025" }, body: "{}",
  })), (error) => error instanceof OnboardingRequestError && error.status === 413);
  await assert.rejects(parseOnboardingRequest(new Request("http://local/onboarding", {
    method: "POST", body: "not-json",
  })), OnboardingRequestError);
});

test("workspace exposes the onboarding tab and panel loading, retry, citation, and empty states", async () => {
  const { readFile } = await import("node:fs/promises");
  const panel = await readFile(new URL("../src/components/onboarding/repository-onboarding-panel.tsx", import.meta.url), "utf8");
  const workspace = await readFile(new URL("../src/components/repositories/repository-workspace.tsx", import.meta.url), "utf8");
  assert.match(workspace, /workspace-tab-onboarding/);
  assert.match(panel, /Generating guide/);
  assert.match(panel, /Retry/);
  assert.match(panel, /Generate onboarding guide/);
  assert.match(panel, /CitedAnswer/);
  assert.match(panel, /SourceDetailPanel/);
  assert.match(panel, /Evidence limitations/);
});
