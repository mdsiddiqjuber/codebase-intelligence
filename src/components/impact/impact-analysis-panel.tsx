"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CitedAnswer } from "@/components/chat/cited-answer";
import { SourceDetailPanel } from "@/components/chat/source-detail-panel";
import { analyzeSymbolImpact, explainSymbolImpact } from "@/lib/impact/client";
import type { ImpactAnalysisResult, ImpactEvidenceStep, ImpactRecord } from "@/services/impact/impact-analyzer";
import type { ImpactExplanationResult } from "@/services/impact/impact-explanation-service";
import type { CitationSource } from "@/services/rag/types";
import type { StructuralNodeSummary } from "@/types/structural-graph";

interface ImpactAnalysisPanelProps {
  repositoryId: string;
  target: StructuralNodeSummary | null;
  autoRunKey: number;
  onSelectNode: (node: StructuralNodeSummary) => void;
  onBackToDetails: () => void;
}

function responseError(error: unknown): string {
  return error instanceof Error ? error.message : "Unable to load impact analysis.";
}

function ImpactEvidenceDiagram({
  path,
  onSelectNode,
}: {
  path: ImpactEvidenceStep[];
  onSelectNode: (node: StructuralNodeSummary) => void;
}) {
  const steps = [...path].reverse();
  const nodes = steps.length > 0
    ? [steps[0].source, ...steps.map((step) => step.destination)]
    : [];
  if (nodes.length < 2) return null;

  const width = Math.max(620, 150 + (nodes.length - 1) * 120);
  const left = 60;
  const right = width - 60;
  const gap = (right - left) / (nodes.length - 1);

  return (
    <div className="mt-2 overflow-x-auto rounded-lg border border-slate-100 bg-slate-50/70">
      <svg
        role="img"
        aria-label={`Dependency path ${nodes.map((node) => node.name).join(" to ")}`}
        viewBox={`0 0 ${width} 104`}
        className="h-[104px] w-full min-w-[620px]"
      >
        {steps.map((step, index) => {
          const fromX = left + index * gap;
          const toX = left + (index + 1) * gap;
          const midX = (fromX + toX) / 2;
          return (
            <g key={`${step.edgeId}-${index}`}>
              <line x1={fromX + 49} y1="60" x2={toX - 53} y2="60" stroke="#64748b" strokeWidth="1.5" />
              <polygon points={`${toX - 53},60 ${toX - 61},55 ${toX - 61},65`} fill="#64748b" />
              <rect x={midX - 36} y="8" width="72" height="18" rx="5" fill="white" stroke="#e2e8f0" />
              <text x={midX} y="20" textAnchor="middle" className="fill-slate-600 text-[9px] font-medium">
                {step.relationshipType}
              </text>
              <text x={midX} y="39" textAnchor="middle" className="fill-slate-400 text-[9px]">
                {step.sourceFilePath}:{step.startLine}
              </text>
            </g>
          );
        })}
        {nodes.map((node, index) => {
          const x = left + index * gap;
          return (
            <g
              key={`${node.id}-${index}`}
              role="button"
              tabIndex={0}
              aria-label={`Navigate to ${node.nodeType} ${node.name} in ${node.filePath}`}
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
              <rect x={x - 50} y="47" width="100" height="38" rx="8" fill="white" stroke="#cbd5e1" />
              <text x={x} y="63" textAnchor="middle" className="fill-slate-800 text-[10px] font-semibold">
                {node.name.length > 14 ? `${node.name.slice(0, 13)}…` : node.name}
              </text>
              <text x={x} y="76" textAnchor="middle" className="fill-slate-500 text-[8px]">
                {node.nodeType} · L{node.startLine}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function ImpactRecordCard({
  impact,
  tone,
  onSelectNode,
}: {
  impact: ImpactRecord;
  tone: "direct" | "indirect" | "module";
  onSelectNode: (node: StructuralNodeSummary) => void;
}) {
  const styles = tone === "direct"
    ? "border-blue-200 bg-blue-50/60"
    : tone === "indirect"
      ? "border-violet-200 bg-violet-50/50"
      : "border-amber-200 bg-amber-50/60";

  return (
    <li className={`rounded-lg border p-3 ${styles}`}>
      <button
        type="button"
        onClick={() => onSelectNode(impact.node)}
        className="w-full rounded text-left focus-visible:outline-2 focus-visible:outline-blue-600"
      >
        <span className="block break-all font-mono text-xs font-semibold text-slate-900">
          {impact.node.name}
        </span>
        <span className="mt-1 block break-all text-[10px] text-slate-600">
          {impact.node.filePath}:{impact.node.startLine}-{impact.node.endLine}
        </span>
        <span className="mt-1 block text-[10px] text-slate-500">
          Depth {impact.depth} · {impact.classification === "potential-module" ? "potential module dependency" : impact.classification}
        </span>
      </button>
      {impact.evidencePaths.map((path, index) => (
        <div key={`${impact.node.id}-${index}`}>
          {impact.evidencePaths.length > 1 && (
            <p className="mt-2 text-[10px] font-medium text-slate-500">Evidence path {index + 1}</p>
          )}
          <ImpactEvidenceDiagram path={path} onSelectNode={onSelectNode} />
        </div>
      ))}
    </li>
  );
}

function ImpactSection({
  title,
  impacts,
  tone,
  onSelectNode,
  emptyText,
}: {
  title: string;
  impacts: ImpactRecord[];
  tone: "direct" | "indirect" | "module";
  onSelectNode: (node: StructuralNodeSummary) => void;
  emptyText?: string;
}) {
  return (
    <section className="space-y-2">
      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
        {title} <span className="font-normal">({impacts.length})</span>
      </h3>
      {impacts.length > 0 ? (
        <ul className="space-y-2">
          {impacts.map((impact) => (
            <ImpactRecordCard key={impact.node.id} impact={impact} tone={tone} onSelectNode={onSelectNode} />
          ))}
        </ul>
      ) : (
        <p className="text-xs text-slate-500">{emptyText ?? "No impacts found."}</p>
      )}
    </section>
  );
}

export function ImpactAnalysisPanel({
  repositoryId,
  target,
  autoRunKey,
  onSelectNode,
  onBackToDetails,
}: ImpactAnalysisPanelProps) {
  const [analysis, setAnalysis] = useState<ImpactAnalysisResult | null>(null);
  const [explanation, setExplanation] = useState<ImpactExplanationResult | null>(null);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [explanationLoading, setExplanationLoading] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [explanationError, setExplanationError] = useState<string | null>(null);
  const [selectedSource, setSelectedSource] = useState<CitationSource | null>(null);
  const analysisController = useRef<AbortController | null>(null);
  const explanationController = useRef<AbortController | null>(null);
  const analysisPending = useRef(false);
  const explanationPending = useRef(false);

  const runAnalysis = useCallback(async () => {
    if (!target || analysisPending.current) return;
    analysisController.current?.abort();
    explanationController.current?.abort();
    const controller = new AbortController();
    analysisController.current = controller;
    analysisPending.current = true;
    setAnalysisLoading(true);
    setAnalysisError(null);
    setExplanation(null);
    setExplanationError(null);
    try {
      const result = await analyzeSymbolImpact(repositoryId, target.id, controller.signal);
      if (!controller.signal.aborted) setAnalysis(result);
    } catch (error) {
      if (!controller.signal.aborted) setAnalysisError(responseError(error));
    } finally {
      if (!controller.signal.aborted) {
        analysisPending.current = false;
        setAnalysisLoading(false);
      }
    }
  }, [repositoryId, target]);

  const runExplanation = useCallback(async () => {
    if (!target || !analysis || explanationPending.current) return;
    explanationController.current?.abort();
    const controller = new AbortController();
    explanationController.current = controller;
    explanationPending.current = true;
    setExplanationLoading(true);
    setExplanationError(null);
    try {
      const result = await explainSymbolImpact(repositoryId, target.id, controller.signal);
      if (result.target.symbol.id !== target.id) {
        throw new Error("The explanation response did not match the selected symbol. Run the analysis again.");
      }
      if (!controller.signal.aborted) setExplanation(result);
    } catch (error) {
      if (!controller.signal.aborted) setExplanationError(responseError(error));
    } finally {
      if (!controller.signal.aborted) {
        explanationPending.current = false;
        setExplanationLoading(false);
      }
    }
  }, [analysis, repositoryId, target]);

  useEffect(() => {
    analysisController.current?.abort();
    explanationController.current?.abort();
    return () => {
      analysisController.current?.abort();
      explanationController.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (autoRunKey < 1 || !target) return;
    const timer = window.setTimeout(() => void runAnalysis(), 0);
    return () => window.clearTimeout(timer);
  }, [autoRunKey, runAnalysis, target]);

  if (!target) {
    return (
      <div className="p-4 text-xs text-slate-500">
        Select a symbol in the graph to analyze its potential impact.
      </div>
    );
  }

  if (selectedSource) {
    return <SourceDetailPanel source={selectedSource} onClose={() => setSelectedSource(null)} />;
  }

  const directImpacts = analysis?.directImpacts ?? [];
  const indirectImpacts = analysis?.indirectImpacts ?? [];
  const moduleImpacts = analysis?.potentialModuleImpacts ?? [];
  const affectedFiles = analysis?.affectedFiles ?? [];
  const graphLimitations = Array.from(new Set(analysis?.limitations ?? []));
  const graphTruncationReasons = analysis?.truncationReasons ?? [];
  const contextTruncationReasons = explanation?.contextTruncationReasons ?? [];
  const explanationLimitations = Array.from(new Set(
    (explanation?.limitations ?? []).filter((limitation) => !graphLimitations.includes(limitation))
  ));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="shrink-0 border-b border-slate-100 pb-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Impact analysis target</p>
            <h3 className="mt-1 break-all font-mono text-sm font-semibold text-slate-900">{target.qualifiedName ?? target.name}</h3>
            <p className="mt-1 break-all text-[10px] text-slate-500">{target.filePath}:{target.startLine}-{target.endLine}</p>
          </div>
          <button type="button" onClick={onBackToDetails} className="shrink-0 rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] font-medium text-slate-600 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600">
            Symbol details
          </button>
        </div>
      </header>

      {!analysis && !analysisLoading && !analysisError && (
        <div className="mt-3 rounded-lg border border-dashed border-slate-300 bg-white p-4 text-center">
          <p className="text-xs text-slate-600">Find callers, references, affected files, and potential module dependencies.</p>
          <button type="button" onClick={() => void runAnalysis()} className="mt-3 rounded-md bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-blue-700">
            Analyze impact
          </button>
        </div>
      )}

      {analysisLoading && (
        <div className="mt-3 flex items-center gap-2 rounded-lg bg-blue-50 p-3 text-xs text-blue-800" aria-live="polite">
          <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-blue-200 border-t-blue-700" aria-hidden="true" />
          Analyzing graph relationships…
        </div>
      )}

      {analysisError && (
        <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3" role="alert">
          <p className="text-xs text-red-800">{analysisError}</p>
          <button type="button" onClick={() => void runAnalysis()} className="mt-2 rounded-md border border-red-200 bg-white px-2.5 py-1.5 text-[10px] font-semibold text-red-700 hover:bg-red-100">
            Retry analysis
          </button>
        </div>
      )}

      {analysis && (
        <div className="subtle-scrollbar mt-3 min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain pr-1">
          {(analysis.isTruncated || explanation?.isTruncated) && (
            <section className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-[11px] leading-5 text-amber-900" role="status">
              <h3 className="font-semibold">Impact coverage is incomplete</h3>
              {analysis.isTruncated && (
                <div className="mt-1">
                  <p className="font-medium">Graph analysis</p>
                  {graphTruncationReasons.length > 0 ? (
                    <ul className="list-disc pl-4">
                      {graphTruncationReasons.map((reason) => (
                        <li key={reason.code}>
                          {reason.description}
                          {reason.limit !== undefined && <span className="ml-1 text-amber-800">(configured limit: {reason.limit})</span>}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>The graph result was truncated. The displayed results may not include every affected symbol or file.</p>
                  )}
                </div>
              )}
              {contextTruncationReasons.length > 0 && (
                <div className="mt-2">
                  <p className="font-medium">AI explanation context</p>
                  <ul className="list-disc pl-4">
                    {contextTruncationReasons.map((reason) => (
                      <li key={reason.code}>
                        {reason.description}
                        {reason.limit !== undefined && <span className="ml-1 text-amber-800">(configured limit: {reason.limit})</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {graphTruncationReasons.length === 0 && contextTruncationReasons.length === 0 && (
                <p className="mt-1">The displayed results may not include every affected symbol or file.</p>
              )}
            </section>
          )}

          {graphLimitations.length > 0 && (
            <section className="rounded-lg border border-slate-200 bg-white p-3">
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Graph analysis limitations</h3>
              <ul className="mt-1 list-disc space-y-1 pl-4 text-[10px] leading-4 text-slate-500">
                {graphLimitations.map((limitation) => <li key={limitation}>{limitation}</li>)}
              </ul>
            </section>
          )}

          <div className="grid grid-cols-2 gap-2 text-center">
            <div className="rounded-lg border border-blue-100 bg-blue-50 p-2">
              <strong className="block text-sm text-blue-800">{directImpacts.length}</strong>
              <span className="text-[10px] text-blue-700">Direct</span>
            </div>
            <div className="rounded-lg border border-violet-100 bg-violet-50 p-2">
              <strong className="block text-sm text-violet-800">{indirectImpacts.length}</strong>
              <span className="text-[10px] text-violet-700">Indirect</span>
            </div>
          </div>

          <ImpactSection title="Direct symbol impacts" impacts={directImpacts} tone="direct" onSelectNode={onSelectNode} />
          <ImpactSection title="Indirect symbol impacts" impacts={indirectImpacts} tone="indirect" onSelectNode={onSelectNode} />

          <section className="space-y-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Affected files ({affectedFiles.length})</h3>
            {affectedFiles.length ? (
              <ul className="space-y-1">
                {affectedFiles.map((file) => (
                  <li key={file.filePath} className="rounded-md border border-slate-200 bg-white p-2">
                    <button type="button" disabled={!file.file} onClick={() => file.file && onSelectNode(file.file)} className="block w-full break-all text-left font-mono text-[10px] font-medium text-blue-700 hover:underline disabled:text-slate-600 disabled:no-underline">
                      {file.filePath}
                    </button>
                    <p className="mt-1 text-[10px] text-slate-500">{file.classification} · depth {file.depth}</p>
                    <p className="mt-1 text-[10px] text-slate-600">
                      {Array.from(new Set(file.evidencePaths.flat().map((step) => `${step.relationshipType} ${step.sourceFilePath}:${step.startLine}`))).join(" · ")}
                    </p>
                  </li>
                ))}
              </ul>
            ) : <p className="text-xs text-slate-500">No affected files found.</p>}
          </section>

          <ImpactSection
            title="Potential module impacts · import relationship only"
            impacts={moduleImpacts}
            tone="module"
            onSelectNode={onSelectNode}
            emptyText="No potential module impacts found."
          />

          <section className="border-t border-slate-200 pt-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-slate-800">AI explanation</h3>
                <p className="mt-1 text-[10px] text-slate-500">Source-backed reasoning and suggested validation areas</p>
              </div>
              <button type="button" disabled={explanationLoading} onClick={() => void runExplanation()} className="shrink-0 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-[10px] font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-60">
                {explanation ? "Refresh" : "Explain"}
              </button>
            </div>
            {explanationLoading && <p className="mt-2 text-xs text-blue-700" aria-live="polite">Generating explanation…</p>}
            {explanationError && (
              <div className="mt-2 rounded-md border border-red-200 bg-red-50 p-2.5" role="alert">
                <p className="text-[11px] text-red-800">{explanationError}</p>
                <button type="button" onClick={() => void runExplanation()} className="mt-2 text-[10px] font-semibold text-red-700 underline">Retry explanation</button>
              </div>
            )}
            {explanation && (
              <div className="mt-3 space-y-4">
                {explanation.inferredConsequences.length > 0 ? (
                  <section>
                    <h4 className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Inferred consequences</h4>
                    <div className="mt-2 space-y-2">
                      {explanation.inferredConsequences.map((item, index) => (
                        <div key={`${item.relatedNodeIds.join("-")}-${index}`} className="rounded-lg border border-slate-200 bg-white p-2.5 text-xs leading-5 text-slate-700">
                          <CitedAnswer answer={item.explanation} sources={explanation.sources} selectedSource={selectedSource} onSelectSource={setSelectedSource} showSources={false} />
                        </div>
                      ))}
                    </div>
                  </section>
                ) : (
                  <p className="rounded-md bg-slate-50 p-2.5 text-[11px] leading-5 text-slate-600">No additional code-backed consequences were returned. Graph relationships remain available above.</p>
                )}
                {explanation.suggestedTests.length > 0 && (
                  <section>
                    <h4 className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Suggested tests</h4>
                    <ul className="mt-2 space-y-2">
                      {explanation.suggestedTests.map((item, index) => (
                        <li key={`${item.relatedNodeIds.join("-")}-${index}`} className="rounded-lg border border-emerald-100 bg-emerald-50/50 p-2.5 text-xs leading-5 text-slate-700">
                          <CitedAnswer answer={item.suggestion} sources={explanation.sources} selectedSource={selectedSource} onSelectSource={setSelectedSource} showSources={false} />
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {explanation.sources.length > 0 && (
                  <section>
                    <h4 className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Sources</h4>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {explanation.sources.map((source) => (
                        <button key={`${source.index}-${source.filePath}-${source.startLine}`} type="button" onClick={() => setSelectedSource(source)} className="max-w-full rounded border border-slate-200 bg-white px-2 py-1 text-left text-[10px] text-blue-700 hover:bg-blue-50">
                          <span className="font-semibold">[Source {source.index}]</span> <span className="font-mono">{source.filePath}:{source.startLine}-{source.endLine}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}
                {explanationLimitations.length > 0 && (
                  <section>
                    <h4 className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">AI explanation limitations</h4>
                    <ul className="mt-1 list-disc space-y-1 pl-4 text-[10px] leading-4 text-slate-500">
                      {explanationLimitations.map((limitation) => <li key={limitation}>{limitation}</li>)}
                    </ul>
                  </section>
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
