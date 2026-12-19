"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  graphCanvasHeight,
  graphNodeWidth,
  layoutGraphEdgeLabels,
  layoutGraphNeighborhood,
} from "@/lib/graph/explorer-utils";
import type {
  StructuralEdgeSummary,
  StructuralNodeSummary,
} from "@/types/structural-graph";

const RELATION_STYLES = {
  IMPORTS: { stroke: "#0f766e", dash: "7 5", label: "Imports" },
  CONTAINS: { stroke: "#64748b", dash: "", label: "Contains" },
  CALLS: { stroke: "#4f46e5", dash: "", label: "Calls" },
  REFERENCES: { stroke: "#d97706", dash: "3 4", label: "References" },
} as const;

const NODE_STYLES: Record<string, { fill: string; stroke: string }> = {
  file: { fill: "#eff6ff", stroke: "#60a5fa" },
  function: { fill: "#f5f3ff", stroke: "#a78bfa" },
  class: { fill: "#eef2ff", stroke: "#818cf8" },
  method: { fill: "#f0fdfa", stroke: "#5eead4" },
  interface: { fill: "#f8fafc", stroke: "#94a3b8" },
  type: { fill: "#fffbeb", stroke: "#fbbf24" },
  enum: { fill: "#fff7ed", stroke: "#fb923c" },
};

interface GraphDiagramProps {
  nodes: StructuralNodeSummary[];
  edges: StructuralEdgeSummary[];
  selectedNodeId: string | null;
  onSelectNode: (node: StructuralNodeSummary) => void;
}

export function GraphDiagram({
  nodes,
  edges,
  selectedNodeId,
  onSelectNode,
}: GraphDiagramProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 900, height: 440 });
  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return;

    const observer = new ResizeObserver(([entry]) => {
      if (entry) {
        setCanvasSize({
          width: Math.max(320, Math.round(entry.contentRect.width)),
          height: Math.max(300, Math.round(entry.contentRect.height)),
        });
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const canvasHeight = graphCanvasHeight(nodes, edges, selectedNodeId, 25, canvasSize.height);
  const positionedNodes = useMemo(
    () => layoutGraphNeighborhood(
      nodes,
      edges,
      selectedNodeId,
      25,
      canvasSize.width,
      canvasHeight
    ),
    [nodes, edges, selectedNodeId, canvasSize.width, canvasHeight]
  );
  const nodeWidth = graphNodeWidth(canvasSize.width);
  const nodeById = new Map(positionedNodes.map((node) => [node.id, node]));
  const visibleEdges = edges.filter(
    (edge) =>
      nodeById.has(edge.sourceNodeId) && nodeById.has(edge.targetNodeId)
  );
  const edgeLabels = new Map(
    layoutGraphEdgeLabels(
      positionedNodes,
      visibleEdges,
      canvasSize.width,
      canvasHeight,
      nodeWidth
    ).map((label) => [label.edgeId, label])
  );

  if (positionedNodes.length === 0) {
    return (
      <div className="flex min-h-64 items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50 px-5 text-center text-sm text-slate-500">
        Select a file or symbol to see its structural relationships.
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-slate-50/70">
      <div ref={viewportRef} className="subtle-scrollbar min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain">
      <svg
        viewBox={`0 0 ${canvasSize.width} ${canvasHeight}`}
        role="group"
        aria-label="Structural relationship graph"
        className="block w-full"
        style={{ height: `${canvasHeight}px` }}
      >
        <defs>
          <marker
            id="structural-graph-arrow"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" />
          </marker>
        </defs>

        {visibleEdges.map((edge) => {
          const source = nodeById.get(edge.sourceNodeId)!;
          const target = nodeById.get(edge.targetNodeId)!;
          const style = RELATION_STYLES[edge.relationshipType];
          const label = edgeLabels.get(edge.id);
          return (
            <g key={edge.id} aria-label={`${style.label} at ${edge.sourceFilePath}:${edge.startLine}`}>
              <title>{`${style.label} · ${edge.sourceFilePath}:${edge.startLine}-${edge.endLine}`}</title>
              <line
                x1={source.x}
                y1={source.y}
                x2={target.x}
                y2={target.y}
                stroke={style.stroke}
                strokeWidth="2"
                strokeDasharray={style.dash}
                markerEnd="url(#structural-graph-arrow)"
                opacity="0.8"
              />
              {label && Math.hypot(label.x - label.anchorX, label.y - label.anchorY) > 1 && (
                <line
                  x1={label.anchorX}
                  y1={label.anchorY}
                  x2={label.x}
                  y2={label.y}
                  stroke={style.stroke}
                  strokeWidth="1.5"
                  opacity="0.75"
                />
              )}
              {label && (
                <g>
                  <rect
                    x={label.x - 39}
                    y={label.y - 10}
                    width="78"
                    height="20"
                    rx="6"
                    fill="white"
                    stroke="#e2e8f0"
                  />
                  <text
                    x={label.x}
                    y={label.y + 4}
                    textAnchor="middle"
                    className="fill-slate-600 text-[10px]"
                  >
                    {style.label}
                  </text>
                </g>
              )}
            </g>
          );
        })}

        {positionedNodes.map((node) => {
          const style = NODE_STYLES[node.nodeType] ?? NODE_STYLES.type;
          const selected = node.id === selectedNodeId;
          const maxLabelLength = Math.max(8, Math.floor(nodeWidth / 8));
          const label = node.name.length > maxLabelLength
            ? `${node.name.slice(0, maxLabelLength - 1)}…`
            : node.name;
          return (
            <g
              key={node.id}
              role="button"
              tabIndex={0}
              aria-pressed={selected}
              aria-label={`${node.nodeType} ${node.name}, ${node.filePath}, lines ${node.startLine} to ${node.endLine}`}
              onClick={() => onSelectNode(node)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelectNode(node);
                }
              }}
              className="cursor-pointer outline-none focus-visible:[&>rect]:stroke-blue-700 focus-visible:[&>rect]:stroke-[3]"
            >
              <title>{`${node.name} · ${node.filePath}:${node.startLine}-${node.endLine}`}</title>
              <rect
                x={node.x - nodeWidth / 2}
                y={node.y - 28}
                width={nodeWidth}
                height="56"
                rx="11"
                fill={selected ? "#dbeafe" : style.fill}
                stroke={selected ? "#2563eb" : style.stroke}
                strokeWidth={selected ? 3 : 1.5}
              />
              <text
                x={node.x}
                y={node.y - 3}
                textAnchor="middle"
                className="fill-slate-900 text-sm font-semibold"
              >
                {label}
              </text>
              <text
                x={node.x}
                y={node.y + 14}
                textAnchor="middle"
                className="fill-slate-500 text-xs"
              >
                {node.nodeType} · L{node.startLine}
              </text>
            </g>
          );
        })}
      </svg>
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-2 border-t border-slate-200 bg-white px-3 py-2 text-[11px] text-slate-600" aria-label="Relationship legend">
        {Object.entries(RELATION_STYLES).map(([type, style]) => (
          <span key={type} className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-5" style={{ backgroundColor: style.stroke }} aria-hidden="true" />
            {style.label}
          </span>
        ))}
      </div>
      {edges.length > visibleEdges.length && (
        <p className="border-t border-slate-100 bg-white px-3 py-2 text-xs text-slate-500">
          Some relationships are hidden because their endpoint nodes are outside this bounded neighborhood.
        </p>
      )}
      {positionedNodes.length === 25 && nodes.length > 25 && (
        <p className="border-t border-slate-100 bg-white px-3 py-2 text-xs text-slate-500">
          Showing 25 nodes. Use the relationship lists to navigate to other symbols.
        </p>
      )}
    </div>
  );
}
