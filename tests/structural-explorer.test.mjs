import assert from "node:assert/strict";
import test from "node:test";

import {
  buildFileTree,
  graphCanvasHeight,
  graphNodeWidth,
  layoutGraphEdgeLabels,
  layoutGraphNeighborhood,
} from "../src/lib/graph/explorer-utils.ts";

function node(id, name = id, overrides = {}) {
  return {
    id,
    nodeType: "function",
    name,
    qualifiedName: name,
    filePath: "src/example.ts",
    startLine: 1,
    endLine: 4,
    metadata: {},
    ...overrides,
  };
}

function edge(id, sourceNodeId, targetNodeId, relationshipType = "CALLS") {
  return {
    id,
    relationshipType,
    sourceNodeId,
    targetNodeId,
    sourceFilePath: "src/example.ts",
    startLine: 2,
    endLine: 2,
    metadata: {},
  };
}

function positioned(id, x, y) {
  return { ...node(id), x, y };
}

function assertLabelAssociated(label, source, target) {
  const dx = target.x - source.x;
  const dy = target.y - source.y;
  const length = Math.hypot(dx, dy);
  const projection = ((label.x - source.x) * dx + (label.y - source.y) * dy) / (length * length);
  const projectedX = source.x + projection * dx;
  const projectedY = source.y + projection * dy;
  const perpendicularDistance = Math.hypot(label.x - projectedX, label.y - projectedY);

  assert.ok(projection >= 0.25 && projection <= 0.75, `label projection ${projection} is too far from the edge midpoint`);
  assert.ok(perpendicularDistance <= 43, `label is ${perpendicularDistance}px from its edge`);
  assert.ok(Math.hypot(label.x - (source.x + target.x) / 2, label.y - (source.y + target.y) / 2) <= 56);
}

test("buildFileTree groups sorted unique paths and filters by full path", () => {
  const tree = buildFileTree([
    "src/utils/format.ts",
    "src/app/page.tsx",
    "src/utils/format.ts",
    "README.md",
  ]);

  assert.deepEqual(tree.map(({ kind, name }) => [kind, name]), [
    ["directory", "src"],
    ["file", "README.md"],
  ]);
  const src = tree[0];
  assert.deepEqual(src.children.map(({ name }) => name), ["app", "utils"]);
  assert.deepEqual(buildFileTree(["src/a.ts", "src/b.ts"], "b.ts")[0].children.map(({ path }) => path), ["src/b.ts"]);
});

test("layoutGraphNeighborhood highlights the selected node and omits missing endpoints", () => {
  const selected = node("selected", "entry");
  const caller = node("caller", "caller");
  const callee = node("callee", "callee");
  const positioned = layoutGraphNeighborhood(
    [caller, selected, callee],
    [
      edge("incoming", "caller", "selected"),
      edge("outgoing", "selected", "callee"),
      edge("truncated", "selected", "not-returned"),
    ],
    "selected"
  );

  assert.equal(positioned.find(({ id }) => id === "selected").x, 450);
  assert.ok(positioned.find(({ id }) => id === "caller").x < 450);
  assert.ok(positioned.find(({ id }) => id === "callee").x > 450);
  const visibleIds = new Set(positioned.map(({ id }) => id));
  const visibleEdges = [
    edge("incoming", "caller", "selected"),
    edge("outgoing", "selected", "callee"),
    edge("truncated", "selected", "not-returned"),
  ].filter(({ sourceNodeId, targetNodeId }) => visibleIds.has(sourceNodeId) && visibleIds.has(targetNodeId));
  assert.deepEqual(visibleEdges.map(({ id }) => id), ["incoming", "outgoing"]);
});

test("layoutGraphNeighborhood bounds rendered nodes", () => {
  const nodes = Array.from({ length: 35 }, (_, index) => node(`node-${index}`));
  assert.equal(layoutGraphNeighborhood(nodes, [], null, 25).length, 25);
});

test("layoutGraphNeighborhood adapts node positions to a narrow panel", () => {
  const positioned = layoutGraphNeighborhood(
    [node("caller"), node("selected"), node("callee")],
    [edge("in", "caller", "selected"), edge("out", "selected", "callee")],
    "selected",
    25,
    360
  );

  assert.equal(positioned.find(({ id }) => id === "selected").x, 180);
  assert.ok(positioned.find(({ id }) => id === "caller").x < 180);
  assert.ok(positioned.find(({ id }) => id === "callee").x > 180);
});

test("connected neighborhoods use canvas height and keep relationship labels clear", () => {
  const selected = node("selected");
  const connected = [node("caller-a"), node("caller-b"), node("callee-a"), node("callee-b")];
  const edges = [
    edge("in-a", "caller-a", "selected"),
    edge("in-b", "caller-b", "selected"),
    edge("out-a", "selected", "callee-a"),
    edge("out-b", "selected", "callee-b"),
  ];
  const nodes = [selected, ...connected];
  const height = graphCanvasHeight(nodes, edges, selected.id, 25, 440);
  const width = 650;
  const positioned = layoutGraphNeighborhood(nodes, edges, selected.id, 25, width, height);
  const labels = layoutGraphEdgeLabels(positioned, edges, width, height, graphNodeWidth(width));

  assert.equal(height, 440);
  assert.equal(labels.length, edges.length);
  for (const label of labels) {
    for (const item of positioned) {
      const overlaps = Math.abs(label.x - item.x) < (78 + graphNodeWidth(width)) / 2 + 7
        && Math.abs(label.y - item.y) < (20 + 56) / 2 + 7;
      assert.equal(overlaps, false);
    }
  }
  for (let left = 0; left < labels.length; left += 1) {
    for (let right = left + 1; right < labels.length; right += 1) {
      const overlaps = Math.abs(labels[left].x - labels[right].x) < 85
        && Math.abs(labels[left].y - labels[right].y) < 27;
      assert.equal(overlaps, false);
    }
  }
});

test("large graph neighborhoods grow vertically to preserve node spacing", () => {
  const selected = node("selected");
  const callers = Array.from({ length: 7 }, (_, index) => node(`caller-${index}`));
  const edges = callers.map((caller, index) => edge(`call-${index}`, caller.id, selected.id));
  const height = graphCanvasHeight([selected, ...callers], edges, selected.id, 25, 440);
  const positioned = layoutGraphNeighborhood([selected, ...callers], edges, selected.id, 25, 650, height);
  const callerYs = positioned.filter(({ id }) => id.startsWith("caller-")).map(({ y }) => y);

  assert.ok(height > 440);
  for (let index = 1; index < callerYs.length; index += 1) {
    assert.ok(callerYs[index] - callerYs[index - 1] >= 88);
  }
});

test("edge labels stay anchored to horizontal, vertical, and diagonal edges", () => {
  const cases = [
    [positioned("hs", 80, 220), positioned("ht", 560, 220)],
    [positioned("vs", 320, 60), positioned("vt", 320, 420)],
    [positioned("ds", 80, 80), positioned("dt", 560, 400)],
  ];

  for (const [source, target] of cases) {
    const relationship = edge("relationship", source.id, target.id, "IMPORTS");
    const [label] = layoutGraphEdgeLabels(
      [source, target],
      [relationship],
      640,
      480,
      graphNodeWidth(640)
    );
    assert.ok(label);
    assertLabelAssociated(label, source, target);
  }
});

test("overlapping relationship labels use nearby positions along their own edges", () => {
  for (const width of [390, 900]) {
    const source = positioned("source", width * 0.16, 250);
    const target = positioned("target", width * 0.84, 250);
    const relationships = [
      edge("contains", source.id, target.id, "CONTAINS"),
      edge("calls", source.id, target.id, "CALLS"),
      edge("references", source.id, target.id, "REFERENCES"),
    ];
    const labels = layoutGraphEdgeLabels(
      [source, target],
      relationships,
      width,
      500,
      graphNodeWidth(width)
    );
    const byId = new Map(labels.map((label) => [label.edgeId, label]));

    assert.equal(labels.length, relationships.length);
    for (const relationship of relationships) {
      assertLabelAssociated(byId.get(relationship.id), source, target);
    }
    for (let left = 0; left < labels.length; left += 1) {
      for (let right = left + 1; right < labels.length; right += 1) {
        const overlaps = Math.abs(labels[left].x - labels[right].x) < 82
          && Math.abs(labels[left].y - labels[right].y) < 24;
        assert.equal(overlaps, false);
      }
    }
  }
});

test("labels near node boxes move only a short distance from the connecting edge", () => {
  const source = positioned("source", 58, 220);
  const target = positioned("target", 332, 220);
  const relationship = edge("near-nodes", source.id, target.id, "CONTAINS");
  const [label] = layoutGraphEdgeLabels(
    [source, target],
    [relationship],
    390,
    440,
    graphNodeWidth(390)
  );

  assert.ok(label);
  assertLabelAssociated(label, source, target);
  assert.ok(Math.abs(label.y - (source.y + target.y) / 2) <= 43);
});
