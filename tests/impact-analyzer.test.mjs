import assert from "node:assert/strict";
import test from "node:test";

import {
  analyzeImpactGraph,
  normalizeImpactAnalysisOptions,
} from "../src/services/impact/impact-analyzer.ts";

const REPOSITORY = "11111111-1111-4111-8111-111111111111";
const GENERATION = "22222222-2222-4222-8222-222222222222";

function graphNode(id, nodeType = "function", overrides = {}) {
  const filePath = overrides.file_path ?? `src/${id}.ts`;
  return {
    id,
    repository_id: REPOSITORY,
    generation_id: GENERATION,
    node_type: nodeType,
    name: id,
    qualified_name: id,
    file_path: filePath,
    start_line: 2,
    end_line: 8,
    metadata: nodeType === "file" ? { language: "typescript" } : { exported: true },
    ...overrides,
  };
}

function graphEdge(id, sourceNodeId, targetNodeId, relationshipType = "CALLS", overrides = {}) {
  return {
    id,
    repositoryId: REPOSITORY,
    generationId: GENERATION,
    relationshipType,
    sourceNodeId,
    targetNodeId,
    sourceFilePath: `src/${sourceNodeId}.ts`,
    startLine: 4,
    endLine: 4,
    metadata: {},
    ...overrides,
  };
}

function analyze(nodes, edges, targetSymbolId = "target", options = {}) {
  return analyzeImpactGraph({
    repositoryId: REPOSITORY,
    generationId: GENERATION,
    targetSymbolId,
    nodes,
    edges,
    options,
  });
}

test("reverse CALLS edges identify direct callers and preserve actual edge direction", () => {
  const targetFile = graphNode("target-file", "file", { file_path: "src/target.ts" });
  const callerFile = graphNode("caller-file", "file", { file_path: "src/caller.ts" });
  const target = graphNode("target", "function", { file_path: "src/target.ts" });
  const caller = graphNode("caller", "method", { file_path: "src/caller.ts" });
  const result = analyze(
    [targetFile, callerFile, target, caller],
    [graphEdge("call", caller.id, target.id)]
  );

  assert.equal(result.target.containingFile.filePath, "src/target.ts");
  assert.equal(result.directImpacts.length, 1);
  assert.equal(result.directImpacts[0].node.id, "caller");
  assert.equal(result.directImpacts[0].evidencePaths[0][0].source.id, "caller");
  assert.equal(result.directImpacts[0].evidencePaths[0][0].destination.id, "target");
  assert.equal(result.directImpacts[0].evidencePaths[0][0].relationshipType, "CALLS");
});

test("reverse REFERENCES edges identify symbols that depend on the target", () => {
  const target = graphNode("target", "interface");
  const consumer = graphNode("consumer", "class");
  const result = analyze([target, consumer], [graphEdge("reference", consumer.id, target.id, "REFERENCES")]);

  assert.deepEqual(result.directImpacts.map(({ node }) => node.id), ["consumer"]);
  assert.equal(result.directImpacts[0].evidencePaths[0][0].relationshipType, "REFERENCES");
});

test("multi-hop reverse traversal distinguishes direct and indirect callers", () => {
  const nodes = [graphNode("target"), graphNode("middle"), graphNode("upstream")];
  const edges = [
    graphEdge("middle-calls-target", "middle", "target"),
    graphEdge("upstream-calls-middle", "upstream", "middle"),
  ];
  const result = analyze(nodes, edges);

  assert.deepEqual(result.directImpacts.map(({ node }) => node.id), ["middle"]);
  assert.equal(result.indirectImpacts[0].node.id, "upstream");
  assert.equal(result.indirectImpacts[0].depth, 2);
  assert.deepEqual(result.indirectImpacts[0].evidencePaths[0].map(({ edgeId }) => edgeId), [
    "middle-calls-target",
    "upstream-calls-middle",
  ]);
});

test("REFERENCES relationships are followed transitively with source-to-target evidence", () => {
  const nodes = [graphNode("target"), graphNode("middle", "type"), graphNode("upstream", "class")];
  const edges = [
    graphEdge("middle-references-target", "middle", "target", "REFERENCES"),
    graphEdge("upstream-references-middle", "upstream", "middle", "REFERENCES"),
  ];
  const result = analyze(nodes, edges);

  assert.equal(result.indirectImpacts[0].node.id, "upstream");
  assert.deepEqual(result.indirectImpacts[0].evidencePaths[0].map((step) => [
    step.relationshipType,
    step.source.id,
    step.destination.id,
  ]), [
    ["REFERENCES", "middle", "target"],
    ["REFERENCES", "upstream", "middle"],
  ]);
});

test("multiple dependency paths deduplicate an impact and retain shortest evidence paths", () => {
  const nodes = [graphNode("target"), graphNode("left"), graphNode("right"), graphNode("upstream")];
  const edges = [
    graphEdge("left-target", "left", "target"),
    graphEdge("right-target", "right", "target"),
    graphEdge("upstream-left", "upstream", "left"),
    graphEdge("upstream-right", "upstream", "right"),
  ];
  const result = analyze(nodes, edges);
  const upstream = result.indirectImpacts.find(({ node }) => node.id === "upstream");

  assert.equal(result.indirectImpacts.filter(({ node }) => node.id === "upstream").length, 1);
  assert.equal(upstream.depth, 2);
  assert.equal(upstream.evidencePaths.length, 2);
});

test("same-file callers keep separate symbol evidence while the affected file aggregates both", () => {
  const geometryPath = "src/math/geometry.ts";
  const nodes = [
    graphNode("geometry-file", "file", { file_path: geometryPath }),
    graphNode("target", "function", { file_path: geometryPath }),
    graphNode("circleArea", "function", { file_path: geometryPath, start_line: 3, end_line: 5 }),
    graphNode("rectangleArea", "function", { file_path: geometryPath, start_line: 8, end_line: 12 }),
  ];
  const edges = [
    graphEdge("circle-call", "circleArea", "target", "CALLS", {
      sourceFilePath: geometryPath,
      startLine: 4,
      endLine: 4,
    }),
    graphEdge("rectangle-call-a", "rectangleArea", "target", "CALLS", {
      sourceFilePath: geometryPath,
      startLine: 9,
      endLine: 9,
    }),
    graphEdge("rectangle-call-b", "rectangleArea", "target", "CALLS", {
      sourceFilePath: geometryPath,
      startLine: 10,
      endLine: 10,
    }),
  ];

  const result = analyze(nodes, edges);
  const circle = result.directImpacts.find(({ node }) => node.id === "circleArea");
  const rectangle = result.directImpacts.find(({ node }) => node.id === "rectangleArea");
  const file = result.affectedFiles.find(({ filePath }) => filePath === geometryPath);

  assert.deepEqual(circle.evidencePaths.flat().map(({ edgeId }) => edgeId), ["circle-call"]);
  assert.deepEqual(rectangle.evidencePaths.flat().map(({ edgeId }) => edgeId), [
    "rectangle-call-a",
    "rectangle-call-b",
  ]);
  assert.deepEqual(file.evidencePaths.flat().map(({ edgeId }) => edgeId), [
    "circle-call",
    "rectangle-call-a",
    "rectangle-call-b",
  ]);
});

test("a later longer path does not replace a previously discovered shorter impact", () => {
  const nodes = [graphNode("target"), graphNode("middle"), graphNode("upstream")];
  const edges = [
    graphEdge("upstream-target", "upstream", "target"),
    graphEdge("middle-target", "middle", "target"),
    graphEdge("upstream-middle", "upstream", "middle"),
  ];
  const result = analyze(nodes, edges);

  const upstream = result.directImpacts.find(({ node }) => node.id === "upstream");
  assert.ok(upstream);
  assert.equal(upstream.depth, 1);
  assert.deepEqual(result.indirectImpacts, []);
  assert.deepEqual(upstream.evidencePaths[0].map(({ edgeId }) => edgeId), ["upstream-target"]);
});

test("cycles terminate and do not replace shorter impact paths", () => {
  const nodes = [graphNode("target"), graphNode("caller-a"), graphNode("caller-b")];
  const edges = [
    graphEdge("b-target", "caller-b", "target"),
    graphEdge("a-b", "caller-a", "caller-b"),
    graphEdge("b-a", "caller-b", "caller-a"),
  ];
  const result = analyze(nodes, edges);

  assert.equal(result.directImpacts.find(({ node }) => node.id === "caller-b").depth, 1);
  assert.equal(result.indirectImpacts.find(({ node }) => node.id === "caller-a").depth, 2);
  assert.equal(result.directImpacts.length + result.indirectImpacts.length, 2);
});

test("maximum depth bounds indirect traversal", () => {
  const nodes = [graphNode("target"), graphNode("middle"), graphNode("upstream")];
  const edges = [graphEdge("middle-target", "middle", "target"), graphEdge("upstream-middle", "upstream", "middle")];
  const result = analyze(nodes, edges, "target", { maxDepth: 1 });

  assert.equal(result.maxDepth, 1);
  assert.deepEqual(result.directImpacts.map(({ node }) => node.id), ["middle"]);
  assert.deepEqual(result.indirectImpacts, []);
  assert.ok(result.limitations.some((limitation) => limitation.includes("maximum depth of 1")));
});

test("result limit is enforced and marks incomplete results", () => {
  const nodes = [graphNode("target"), graphNode("caller-a"), graphNode("caller-b")];
  const result = analyze(
    nodes,
    [graphEdge("a-target", "caller-a", "target"), graphEdge("b-target", "caller-b", "target")],
    "target",
    { limit: 1 }
  );

  assert.equal(result.directImpacts.length, 1);
  assert.equal(result.isTruncated, true);
});

test("IMPORTS are reported only as potential module impacts with file-level evidence", () => {
  const nodes = [
    graphNode("target-file", "file", { file_path: "src/target.ts" }),
    graphNode("target", "function", { file_path: "src/target.ts" }),
    graphNode("importer-file", "file", { file_path: "src/importer.ts" }),
    graphNode("upstream-file", "file", { file_path: "src/upstream.ts" }),
  ];
  const edges = [
    graphEdge("imports-target", "importer-file", "target-file", "IMPORTS"),
    graphEdge("imports-importer", "upstream-file", "importer-file", "IMPORTS"),
  ];
  const result = analyze(nodes, edges);

  assert.deepEqual(result.directImpacts, []);
  assert.deepEqual(result.indirectImpacts, []);
  assert.deepEqual(result.affectedFiles, []);
  assert.deepEqual(result.potentialModuleImpacts.map(({ node }) => node.filePath), [
    "src/importer.ts",
  ]);
  assert.equal(result.potentialModuleImpacts[0].classification, "potential-module");
  assert.deepEqual(result.potentialModuleImpacts[0].evidencePaths[0].map((step) => [
    step.relationshipType,
    step.source.filePath,
    step.destination.filePath,
  ]), [["IMPORTS", "src/importer.ts", "src/target.ts"]]);
});

test("imports of files containing impacted symbols stay separate from symbol impacts", () => {
  const nodes = [
    graphNode("target-file", "file", { file_path: "src/target.ts" }),
    graphNode("target", "function", { file_path: "src/target.ts" }),
    graphNode("caller-file", "file", { file_path: "src/caller.ts" }),
    graphNode("caller", "function", { file_path: "src/caller.ts" }),
    graphNode("importer-file", "file", { file_path: "src/transform.ts" }),
  ];
  const edges = [
    graphEdge("calls-target", "caller", "target", "CALLS"),
    graphEdge("imports-caller-file", "importer-file", "caller-file", "IMPORTS"),
  ];
  const result = analyze(nodes, edges);

  assert.deepEqual(result.directImpacts.map(({ node }) => node.id), ["caller"]);
  assert.deepEqual(result.indirectImpacts, []);
  assert.deepEqual(result.potentialModuleImpacts.map(({ node }) => node.filePath), ["src/transform.ts"]);
  assert.equal(result.potentialModuleImpacts[0].evidencePaths[0][0].source.filePath, "src/transform.ts");
  assert.equal(result.potentialModuleImpacts[0].evidencePaths[0][0].destination.filePath, "src/caller.ts");
});

test("CONTAINS ownership edges are not traversed as dependencies", () => {
  const target = graphNode("target");
  const owner = graphNode("owner", "class");
  const result = analyze([target, owner], [graphEdge("owns-target", owner.id, target.id, "CONTAINS")]);

  assert.deepEqual(result.directImpacts, []);
  assert.deepEqual(result.indirectImpacts, []);
  assert.deepEqual(result.potentialModuleImpacts, []);
});

test("nodes and edges from inactive generations are excluded", () => {
  const target = graphNode("target");
  const inactiveCaller = graphNode("old-caller", "function", {
    generation_id: "33333333-3333-4333-8333-333333333333",
  });
  const result = analyze(
    [target, inactiveCaller],
    [graphEdge("old-call", inactiveCaller.id, target.id, "CALLS", {
      generationId: "33333333-3333-4333-8333-333333333333",
    })]
  );

  assert.deepEqual(result.directImpacts, []);
});

test("missing targets return null and an empty active graph returns a valid empty result", () => {
  const target = graphNode("target");
  assert.equal(analyze([], []), null);

  const result = analyze([target], []);
  assert.deepEqual(result.directImpacts, []);
  assert.deepEqual(result.indirectImpacts, []);
  assert.deepEqual(result.affectedFiles, []);
});

test("impact options use bounded defaults and reject values outside hard limits", () => {
  assert.deepEqual(normalizeImpactAnalysisOptions(), { maxDepth: 3, limit: 100 });
  assert.throws(() => normalizeImpactAnalysisOptions({ maxDepth: 6 }), /maxDepth/);
  assert.throws(() => normalizeImpactAnalysisOptions({ limit: 201 }), /limit/);
});
