"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FileTree } from "@/components/graph/file-tree";
import { GraphDiagram } from "@/components/graph/graph-diagram";
import { ImpactAnalysisPanel } from "@/components/impact/impact-analysis-panel";
import type {
  FileGraphDetails,
  RepositoryGraphOverview,
  SymbolRelationshipsResult,
} from "@/services/graph/graph-queries";
import type { RepositorySummary } from "@/lib/repositories/types";
import type { StructuralNodeSummary } from "@/types/structural-graph";

type ExplorerPanel = "files" | "graph" | "details";

async function requestJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal });
  const payload = (await response.json().catch(() => null)) as
    | (T & { error?: never })
    | { error?: string }
    | null;
  if (!response.ok) {
    throw new Error(
      payload && "error" in payload && typeof payload.error === "string"
        ? payload.error
        : `Request failed with status ${response.status}`
    );
  }
  if (!payload) throw new Error("The graph API returned an empty response.");
  return payload as T;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Unable to load structural data.";
}

function RelationshipSection({
  title,
  nodes,
  onSelect,
}: {
  title: string;
  nodes: StructuralNodeSummary[];
  onSelect: (node: StructuralNodeSummary) => void;
}) {
  return (
    <section>
      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
        {title} <span className="font-normal">({nodes.length})</span>
      </h3>
      {nodes.length ? (
        <ul className="mt-1.5 space-y-1">
          {nodes.map((node) => (
            <li key={node.id}>
              <button
                type="button"
                onClick={() => onSelect(node)}
                className="group w-full rounded-md px-2 py-1.5 text-left hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600"
                title={`${node.filePath}:${node.startLine}-${node.endLine}`}
              >
                <span className="block truncate font-mono text-xs font-medium text-slate-800 group-hover:text-blue-700">
                  {node.name}
                </span>
                <span className="block truncate text-[10px] text-slate-500">
                  {node.filePath}:{node.startLine} · {node.nodeType}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1.5 text-xs text-slate-400">No relationships found.</p>
      )}
    </section>
  );
}

function SymbolDetails({
  relationships,
  onSelectNode,
  onAnalyzeImpact,
}: {
  relationships: SymbolRelationshipsResult;
  onSelectNode: (node: StructuralNodeSummary) => void;
  onAnalyzeImpact: () => void;
}) {
  const { symbol } = relationships;
  const exported = symbol.metadata.exported === true;
  return (
    <div className="space-y-4">
      <div>
        <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-semibold uppercase text-blue-700">
          {symbol.nodeType}
        </span>
        {exported && (
          <span className="ml-1.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
            exported
          </span>
        )}
        <h3 className="mt-2 break-all font-mono text-sm font-semibold text-slate-900">
          {symbol.qualifiedName ?? symbol.name}
        </h3>
        <p className="mt-1 break-all font-mono text-[11px] text-slate-500">
          {symbol.filePath}
        </p>
        <p className="mt-1 text-xs text-slate-600">
          Lines {symbol.startLine}–{symbol.endLine}
        </p>
      </div>
      <div className="space-y-3 border-t border-slate-100 pt-3">
        <button
          type="button"
          onClick={onAnalyzeImpact}
          className="w-full rounded-md bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-blue-700"
        >
          Analyze Impact
        </button>
        <RelationshipSection title="Contained by" nodes={relationships.containedBy} onSelect={onSelectNode} />
        <RelationshipSection title="Contains" nodes={relationships.contains} onSelect={onSelectNode} />
        <RelationshipSection title="Callers" nodes={relationships.callers} onSelect={onSelectNode} />
        <RelationshipSection title="Callees" nodes={relationships.callees} onSelect={onSelectNode} />
        <RelationshipSection title="References" nodes={relationships.references} onSelect={onSelectNode} />
        <RelationshipSection title="Referenced by" nodes={relationships.referencedBy} onSelect={onSelectNode} />
      </div>
    </div>
  );
}

export function StructuralGraphExplorer({
  repository,
}: {
  repository: RepositorySummary;
}) {
  const [overview, setOverview] = useState<RepositoryGraphOverview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileDetails, setFileDetails] = useState<FileGraphDetails | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [selectedSymbolId, setSelectedSymbolId] = useState<string | null>(null);
  const [symbolDetails, setSymbolDetails] = useState<SymbolRelationshipsResult | null>(null);
  const [symbolLoading, setSymbolLoading] = useState(false);
  const [symbolError, setSymbolError] = useState<string | null>(null);
  const [mobilePanel, setMobilePanel] = useState<ExplorerPanel>("graph");
  const [detailsMode, setDetailsMode] = useState<"symbol" | "impact">("symbol");
  const [impactAutoRunKey, setImpactAutoRunKey] = useState(0);
  const overviewController = useRef<AbortController | null>(null);
  const fileController = useRef<AbortController | null>(null);
  const symbolController = useRef<AbortController | null>(null);

  const loadSymbol = useCallback(async (symbolId: string) => {
    symbolController.current?.abort();
    const controller = new AbortController();
    symbolController.current = controller;
    setSelectedSymbolId(symbolId);
    setDetailsMode("symbol");
    setSymbolDetails(null);
    setSymbolLoading(true);
    setSymbolError(null);
    try {
      const result = await requestJson<SymbolRelationshipsResult>(
        `/api/repositories/${repository.id}/graph/symbols/${symbolId}?limit=30`,
        controller.signal
      );
      if (!controller.signal.aborted) setSymbolDetails(result);
    } catch (error) {
      if (!controller.signal.aborted) setSymbolError(errorText(error));
    } finally {
      if (!controller.signal.aborted) setSymbolLoading(false);
    }
  }, [repository.id]);

  const loadFile = useCallback(async (
    filePath: string,
    preferredSymbolId: string | null = null
  ) => {
    fileController.current?.abort();
    symbolController.current?.abort();
    const controller = new AbortController();
    fileController.current = controller;
    setSelectedFile(filePath);
    setSelectedSymbolId(null);
    setFileDetails(null);
    setFileLoading(true);
    setFileError(null);
    setSymbolDetails(null);
    setSymbolLoading(false);
    setSymbolError(null);
    const url = `/api/repositories/${repository.id}/graph?filePath=${encodeURIComponent(filePath)}&limit=200`;
    try {
      const details = await requestJson<FileGraphDetails>(url, controller.signal);
      if (controller.signal.aborted) return;
      setFileDetails(details);
      const symbol = details.definedSymbols.find((node) => node.id === preferredSymbolId)
        ?? details.definedSymbols[0];
      if (symbol) await loadSymbol(symbol.id);
    } catch (error) {
      if (!controller.signal.aborted) setFileError(errorText(error));
    } finally {
      if (!controller.signal.aborted) setFileLoading(false);
    }
  }, [loadSymbol, repository.id]);

  useEffect(() => {
    const controller = new AbortController();
    overviewController.current = controller;
    void requestJson<RepositoryGraphOverview>(
      `/api/repositories/${repository.id}/graph?limit=200`,
      controller.signal
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        setOverview(result);
        const firstFile = result.nodes.find((node) => node.nodeType === "file")?.filePath;
        if (firstFile) void loadFile(firstFile);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setOverviewError(errorText(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setOverviewLoading(false);
      });
    return () => controller.abort();
  }, [loadFile, repository.id]);

  useEffect(() => () => {
    overviewController.current?.abort();
    fileController.current?.abort();
    symbolController.current?.abort();
  }, []);

  const filePaths = useMemo(
    () => Array.from(new Set(
      (overview?.nodes ?? [])
        .filter((node) => node.nodeType === "file")
        .map((node) => node.filePath)
    )).sort((a, b) => a.localeCompare(b)),
    [overview]
  );

  const diagramNodes = useMemo(() => {
    if (symbolDetails) {
      return [
        symbolDetails.symbol,
        ...symbolDetails.containedBy,
        ...symbolDetails.contains,
        ...symbolDetails.callers,
        ...symbolDetails.callees,
        ...symbolDetails.references,
        ...symbolDetails.referencedBy,
      ];
    }
    if (!fileDetails) return [];
    return [
      ...(fileDetails.fileNode ? [fileDetails.fileNode] : []),
      ...fileDetails.definedSymbols,
      ...fileDetails.imports,
      ...fileDetails.dependencies,
    ];
  }, [fileDetails, symbolDetails]);

  const selectedNodeId = symbolDetails?.symbol.id ?? fileDetails?.fileNode?.id ?? null;
  const diagramEdges = symbolDetails?.edges ?? fileDetails?.edges ?? [];

  const selectFile = (filePath: string) => {
    setMobilePanel("graph");
    setDetailsMode("symbol");
    void loadFile(filePath);
  };

  const selectNode = (node: StructuralNodeSummary) => {
    if (node.nodeType === "file") {
      selectFile(node.filePath);
      return;
    }
    setDetailsMode("symbol");
    if (node.filePath === selectedFile && fileDetails?.definedSymbols.some((item) => item.id === node.id)) {
      void loadSymbol(node.id);
    } else {
      void loadFile(node.filePath, node.id);
    }
  };

  const analyzeSelectedSymbol = () => {
    if (!symbolDetails) return;
    setDetailsMode("impact");
    setMobilePanel("details");
    setImpactAutoRunKey((key) => key + 1);
  };

  const retryOverview = () => {
    const controller = new AbortController();
    overviewController.current?.abort();
    overviewController.current = controller;
    setOverviewLoading(true);
    setOverviewError(null);
    void requestJson<RepositoryGraphOverview>(
      `/api/repositories/${repository.id}/graph?limit=200`,
      controller.signal
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        setOverview(result);
        const firstFile = result.nodes.find((node) => node.nodeType === "file")?.filePath;
        if (firstFile) void loadFile(firstFile);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setOverviewError(errorText(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setOverviewLoading(false);
      });
  };

  const selectedLanguage = typeof fileDetails?.fileNode?.metadata.language === "string"
    ? fileDetails.fileNode.metadata.language
    : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-slate-50">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2.5 sm:px-5">
        <div>
          <h1 className="text-sm font-semibold text-slate-900">Structural Explorer</h1>
          <p className="text-[11px] text-slate-500">
            {overview?.generationId
              ? `${filePaths.length} files in this graph view · generation ${overview.generationId.slice(0, 8)}`
              : "Browse indexed files and their relationships"}
          </p>
        </div>
        <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[10px] font-medium text-slate-600">
          Active generation
        </span>
      </div>

      {overview?.nodes.length === 200 && (
        <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800 sm:px-5">
          The graph overview is capped at 200 nodes. This file list may be incomplete for large repositories.
        </div>
      )}

      {overviewLoading ? (
        <div className="grid min-h-0 min-w-0 flex-1 gap-3 p-3 md:grid-cols-[minmax(210px,0.8fr)_minmax(0,1.2fr)] xl:grid-cols-[minmax(210px,260px)_minmax(0,1fr)_minmax(250px,320px)]">
          <div className="hidden min-w-0 animate-pulse rounded-xl border border-slate-200 bg-white p-4 md:block" />
          <div className="min-w-0 animate-pulse rounded-xl border border-slate-200 bg-white p-5">
            <div className="h-5 w-48 rounded bg-slate-200" />
            <div className="mt-4 h-72 rounded-lg bg-slate-100" />
          </div>
          <div className="hidden min-w-0 animate-pulse rounded-xl border border-slate-200 bg-white p-4 md:block" />
        </div>
      ) : overviewError ? (
        <div className="m-4 rounded-xl border border-red-200 bg-white p-5" role="alert">
          <p className="text-sm font-medium text-red-800">Unable to load the structural graph</p>
          <p className="mt-1 text-xs text-red-700">{overviewError}</p>
          <button type="button" onClick={retryOverview} className="mt-3 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-blue-700">
            Try again
          </button>
        </div>
      ) : !overview?.generationId || filePaths.length === 0 ? (
        <div className="m-4 rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center">
          <h2 className="text-sm font-semibold text-slate-800">No structural graph is available yet</h2>
          <p className="mx-auto mt-2 max-w-lg text-xs leading-5 text-slate-500">
            This repository has no active graph generation or no file nodes were returned. Complete an ingestion with structural extraction to explore files and symbols.
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <nav className="grid shrink-0 grid-cols-3 gap-1 border-b border-slate-200 bg-white p-2 md:hidden" role="tablist" aria-label="Explorer panels">
            {([
              ["files", "Files"],
              ["graph", "Graph"],
              ["details", "Details"],
            ] as const).map(([panel, label]) => (
              <button
                key={panel}
                type="button"
                role="tab"
                aria-selected={mobilePanel === panel}
                aria-controls={`explorer-${panel}-panel`}
                onClick={() => setMobilePanel(panel)}
                className={`rounded-md px-2 py-2 text-xs font-medium focus-visible:outline-2 focus-visible:outline-blue-600 ${mobilePanel === panel ? "bg-blue-50 text-blue-700" : "text-slate-600 hover:bg-slate-50"}`}
              >
                {label}
              </button>
            ))}
          </nav>

          <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-1 gap-3 overflow-hidden p-3 md:grid-cols-[minmax(210px,0.8fr)_minmax(0,1.2fr)] md:grid-rows-[minmax(360px,1fr)_minmax(240px,0.65fr)] md:overflow-y-auto xl:grid-cols-[minmax(210px,260px)_minmax(0,1fr)_minmax(250px,320px)] xl:grid-rows-1 xl:overflow-hidden">
          <aside id="explorer-files-panel" role="tabpanel" aria-label="File explorer" className={`${mobilePanel === "files" ? "flex" : "hidden"} min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white p-3 md:flex`}>
            <div className="mb-2 flex shrink-0 items-center justify-between">
              <h2 className="text-xs font-semibold text-slate-800">Files</h2>
              <span className="text-[10px] text-slate-400">{filePaths.length}</span>
            </div>
            <FileTree filePaths={filePaths} selectedPath={selectedFile} onSelect={selectFile} />
          </aside>

          <section id="explorer-graph-panel" role="tabpanel" aria-label="Graph visualization" className={`${mobilePanel === "graph" ? "flex" : "hidden"} min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white p-3 shadow-2xs sm:p-4 md:flex`}>
            <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="truncate font-mono text-xs font-semibold text-slate-800" title={selectedFile ?? undefined}>
                  {selectedFile ?? "Select a file"}
                </h2>
                <p className="mt-1 text-[11px] text-slate-500">
                  {fileDetails
                    ? `${fileDetails.definedSymbols.length} symbols · ${fileDetails.imports.length} imports · ${fileDetails.dependencies.length} dependencies`
                    : "Directed relationships from the active graph generation"}
                </p>
              </div>
              {selectedLanguage && (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                  {selectedLanguage}
                </span>
              )}
            </div>

            {fileLoading || symbolLoading ? (
              <div className="flex min-h-72 flex-1 animate-pulse items-center justify-center rounded-lg bg-slate-50 text-xs text-slate-400">
                Loading active-generation relationships…
              </div>
            ) : fileError || symbolError ? (
              <div className="flex min-h-72 flex-1 flex-col items-center justify-center rounded-lg border border-red-100 bg-red-50/50 p-5 text-center" role="alert">
                <p className="text-xs font-medium text-red-800">{fileError ?? symbolError}</p>
                {selectedFile && (
                  <button type="button" onClick={() => selectFile(selectedFile)} className="mt-3 rounded-md border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-red-600">
                    Retry file
                  </button>
                )}
              </div>
            ) : fileDetails && !fileDetails.fileNode && fileDetails.definedSymbols.length === 0 ? (
              <div className="flex min-h-72 flex-1 items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50 px-5 text-center text-xs text-slate-500">
                This file is not represented in the active structural generation.
              </div>
            ) : (
              <div className="min-h-0 min-w-0 flex-1">
                <GraphDiagram
                  nodes={diagramNodes}
                  edges={diagramEdges}
                  selectedNodeId={selectedNodeId}
                  onSelectNode={selectNode}
                />
              </div>
            )}

            {fileDetails && fileDetails.definedSymbols.length > 0 && (
              <div className="mt-3 border-t border-slate-100 pt-3">
                <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-slate-500">Symbols in this file</p>
                <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                  {fileDetails.definedSymbols.map((node) => (
                    <button key={node.id} type="button" onClick={() => selectNode(node)} aria-pressed={selectedSymbolId === node.id} className={`rounded-md border px-2 py-1 font-mono text-[10px] focus-visible:outline-2 focus-visible:outline-blue-600 ${selectedSymbolId === node.id ? "border-blue-300 bg-blue-50 text-blue-700" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"}`}>
                      {node.name} <span className="font-sans text-slate-400">L{node.startLine}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>

          <aside id="explorer-details-panel" role="tabpanel" aria-label={detailsMode === "impact" ? "Impact analysis" : "Selected symbol details"} className={`${mobilePanel === "details" ? "flex" : "hidden"} min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white p-3 md:col-span-2 md:row-start-2 md:flex xl:col-span-1 xl:row-auto`}>
            <h2 className="mb-3 shrink-0 border-b border-slate-100 pb-2 text-xs font-semibold text-slate-800">{detailsMode === "impact" ? "Impact Analysis" : "Details"}</h2>
            <div className={`subtle-scrollbar min-h-0 flex-1 overscroll-contain ${detailsMode === "impact" ? "flex flex-col overflow-hidden" : "overflow-y-auto"}`}>
            {symbolLoading ? (
              <div className="space-y-2 animate-pulse">
                <div className="h-4 w-32 rounded bg-slate-200" />
                <div className="h-3 w-full rounded bg-slate-100" />
                <div className="h-24 rounded bg-slate-100" />
              </div>
            ) : symbolError ? (
              <p className="text-xs text-red-700" role="alert">{symbolError}</p>
            ) : symbolDetails ? (
              detailsMode === "impact" ? (
                <ImpactAnalysisPanel
                  key={`${repository.id}-${symbolDetails.symbol.id}`}
                  repositoryId={repository.id}
                  target={symbolDetails.symbol}
                  autoRunKey={impactAutoRunKey}
                  onSelectNode={selectNode}
                  onBackToDetails={() => setDetailsMode("symbol")}
                />
              ) : (
                <SymbolDetails relationships={symbolDetails} onSelectNode={selectNode} onAnalyzeImpact={analyzeSelectedSymbol} />
              )
            ) : fileDetails ? (
              <div className="space-y-3 text-xs text-slate-600">
                <div>
                  <p className="font-semibold text-slate-800">{selectedFile}</p>
                  <p className="mt-1">{selectedLanguage ?? "Source file"}</p>
                  {fileDetails.fileNode && <p className="mt-1">Lines {fileDetails.fileNode.startLine}–{fileDetails.fileNode.endLine}</p>}
                </div>
                <p>Select a function, class, method, or other symbol to load its callers, callees, references, and container.</p>
                <RelationshipSection title="Imports" nodes={fileDetails.imports} onSelect={selectNode} />
                <RelationshipSection title="Dependencies" nodes={fileDetails.dependencies} onSelect={selectNode} />
              </div>
            ) : (
              <p className="text-xs text-slate-500">Select a symbol to inspect its relationships.</p>
            )}
            </div>
          </aside>
          </div>
        </div>
      )}
    </div>
  );
}
