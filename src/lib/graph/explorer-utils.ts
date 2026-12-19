import type {
  StructuralEdgeSummary,
  StructuralNodeSummary,
} from "@/types/structural-graph";

export interface FileTreeFile {
  kind: "file";
  path: string;
  name: string;
}

export interface FileTreeDirectory {
  kind: "directory";
  path: string;
  name: string;
  children: FileTreeEntry[];
}

export type FileTreeEntry = FileTreeFile | FileTreeDirectory;

export interface PositionedGraphNode extends StructuralNodeSummary {
  x: number;
  y: number;
}

export interface PositionedGraphLabel {
  edgeId: string;
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
}

export function graphNodeWidth(canvasWidth: number): number {
  return Math.min(156, Math.max(92, canvasWidth * 0.22));
}

export function buildFileTree(
  filePaths: readonly string[],
  filter = ""
): FileTreeEntry[] {
  const root: FileTreeDirectory = {
    kind: "directory",
    path: "",
    name: "",
    children: [],
  };
  const normalizedFilter = filter.trim().toLowerCase();
  const uniquePaths = Array.from(new Set(filePaths)).sort((a, b) =>
    a.localeCompare(b)
  );

  for (const filePath of uniquePaths) {
    if (normalizedFilter && !filePath.toLowerCase().includes(normalizedFilter)) {
      continue;
    }

    const segments = filePath.split("/").filter(Boolean);
    let directory = root;
    for (const [index, segment] of segments.entries()) {
      const path = segments.slice(0, index + 1).join("/");
      const isFile = index === segments.length - 1;
      if (isFile) {
        directory.children.push({ kind: "file", path: filePath, name: segment });
        continue;
      }

      let child = directory.children.find(
        (entry): entry is FileTreeDirectory =>
          entry.kind === "directory" && entry.path === path
      );
      if (!child) {
        child = { kind: "directory", path, name: segment, children: [] };
        directory.children.push(child);
      }
      directory = child;
    }
  }

  const sortEntries = (entries: FileTreeEntry[]) => {
    entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const entry of entries) {
      if (entry.kind === "directory") sortEntries(entry.children);
    }
  };
  sortEntries(root.children);
  return root.children;
}

export function layoutGraphNeighborhood(
  nodes: readonly StructuralNodeSummary[],
  edges: readonly StructuralEdgeSummary[],
  selectedNodeId: string | null,
  maxNodes = 25,
  width = 900,
  height = 500
): PositionedGraphNode[] {
  const uniqueNodes = new Map<string, StructuralNodeSummary>();
  for (const node of nodes) {
    if (!uniqueNodes.has(node.id)) uniqueNodes.set(node.id, node);
  }

  const selected = selectedNodeId ? uniqueNodes.get(selectedNodeId) : undefined;
  const ordered = [
    ...(selected ? [selected] : []),
    ...Array.from(uniqueNodes.values()).filter((node) => node.id !== selectedNodeId),
  ].slice(0, Math.max(1, maxNodes));
  if (ordered.length === 0) return [];

  const incomingIds = new Set(
    edges
      .filter((edge) => edge.targetNodeId === selectedNodeId)
      .map((edge) => edge.sourceNodeId)
  );
  const outgoingIds = new Set(
    edges
      .filter((edge) => edge.sourceNodeId === selectedNodeId)
      .map((edge) => edge.targetNodeId)
  );
  const left: StructuralNodeSummary[] = [];
  const right: StructuralNodeSummary[] = [];
  for (const node of ordered) {
    if (node.id === selectedNodeId) continue;
    if (incomingIds.has(node.id)) left.push(node);
    else if (outgoingIds.has(node.id)) right.push(node);
    else (left.length <= right.length ? left : right).push(node);
  }

  const positioned = new Map<string, { x: number; y: number }>();
  if (selected) positioned.set(selected.id, { x: width / 2, y: height / 2 });

  const placeColumn = (column: StructuralNodeSummary[], x: number) => {
    const verticalMargin = 60;
    column.forEach((node, index) => {
      positioned.set(node.id, {
        x,
        y: column.length === 1
          ? height / 2
          : verticalMargin + (index * (height - verticalMargin * 2)) / (column.length - 1),
      });
    });
  };
  const horizontalMargin = graphNodeWidth(width) / 2 + 12;
  placeColumn(left, selected ? horizontalMargin : width * 0.3);
  placeColumn(right, selected ? width - horizontalMargin : width * 0.7);

  return ordered.map((node) => ({ ...node, ...positioned.get(node.id)! }));
}

export function graphCanvasHeight(
  nodes: readonly StructuralNodeSummary[],
  edges: readonly StructuralEdgeSummary[],
  selectedNodeId: string | null,
  maxNodes: number,
  availableHeight: number
): number {
  const uniqueNodes = new Map<string, StructuralNodeSummary>();
  for (const node of nodes) {
    if (!uniqueNodes.has(node.id)) uniqueNodes.set(node.id, node);
  }
  const ordered = [
    ...(selectedNodeId && uniqueNodes.has(selectedNodeId)
      ? [uniqueNodes.get(selectedNodeId)!]
      : []),
    ...Array.from(uniqueNodes.values()).filter((node) => node.id !== selectedNodeId),
  ].slice(0, Math.max(1, maxNodes));
  const incoming = new Set(
    edges.filter((edge) => edge.targetNodeId === selectedNodeId).map((edge) => edge.sourceNodeId)
  );
  const outgoing = new Set(
    edges.filter((edge) => edge.sourceNodeId === selectedNodeId).map((edge) => edge.targetNodeId)
  );
  let leftCount = 0;
  let rightCount = 0;
  for (const node of ordered) {
    if (node.id === selectedNodeId) continue;
    if (incoming.has(node.id)) leftCount += 1;
    else if (outgoing.has(node.id)) rightCount += 1;
    else if (leftCount <= rightCount) leftCount += 1;
    else rightCount += 1;
  }
  const largestColumn = Math.max(leftCount, rightCount);
  const requiredHeight = largestColumn > 1
    ? 120 + (largestColumn - 1) * 88
    : availableHeight;
  return Math.max(availableHeight, requiredHeight);
}

export function layoutGraphEdgeLabels(
  nodes: readonly PositionedGraphNode[],
  edges: readonly StructuralEdgeSummary[],
  width: number,
  height: number,
  nodeWidth: number
): PositionedGraphLabel[] {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const placed: PositionedGraphLabel[] = [];
  const labelWidth = 78;
  const labelHeight = 20;
  const padding = 4;
  const normalOffsets = [0, -8, 8, -16, 16, -24, 24, -32, 32, -42, 42];
  const tangentOffsets = [0, -12, 12, -24, 24, -36, 36];

  for (const edge of edges) {
    const source = nodeById.get(edge.sourceNodeId);
    const target = nodeById.get(edge.targetNodeId);
    if (!source || !target) continue;

    const dx = target.x - source.x;
    const dy = target.y - source.y;
    const length = Math.hypot(dx, dy);
    if (length === 0) continue;
    const tangentX = dx / length;
    const tangentY = dy / length;
    const normalX = -tangentY;
    const normalY = tangentX;
    const midpointX = (source.x + target.x) / 2;
    const midpointY = (source.y + target.y) / 2;

    let candidate: PositionedGraphLabel | undefined;
    for (const tangentOffset of tangentOffsets) {
      for (const normalOffset of normalOffsets) {
        const anchorX = midpointX + tangentX * tangentOffset;
        const anchorY = midpointY + tangentY * tangentOffset;
        const point = {
          x: anchorX + normalX * normalOffset,
          y: anchorY + normalY * normalOffset,
        };
        if (
          point.x < labelWidth / 2 + padding ||
          point.x > width - labelWidth / 2 - padding ||
          point.y < labelHeight / 2 + padding ||
          point.y > height - labelHeight / 2 - padding
        ) continue;

        const overlapsNode = nodes.some((node) =>
          Math.abs(point.x - node.x) < (labelWidth + nodeWidth) / 2 + padding &&
          Math.abs(point.y - node.y) < (labelHeight + 56) / 2 + padding
        );
        if (overlapsNode) continue;

        const overlapsLabel = placed.some((label) =>
          Math.abs(point.x - label.x) < labelWidth + padding &&
          Math.abs(point.y - label.y) < labelHeight + padding
        );
        if (overlapsLabel) continue;

        candidate = { edgeId: edge.id, ...point, anchorX, anchorY };
        break;
      }
      if (candidate) break;
    }

    if (candidate) placed.push(candidate);
  }

  return placed;
}
