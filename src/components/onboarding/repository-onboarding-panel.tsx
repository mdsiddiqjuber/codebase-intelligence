"use client";

import { useEffect, useRef, useState } from "react";
import { CitedAnswer } from "@/components/chat/cited-answer";
import { SourceDetailPanel } from "@/components/chat/source-detail-panel";
import type { RepositoryOnboardingGuide } from "@/services/onboarding/onboarding-service";
import type { CitationSource } from "@/services/rag/types";

const SECTION_ORDER = [
  "projectOverview",
  "architectureOverview",
  "keyFiles",
  "executionFlows",
  "recommendedReadingOrder",
  "setupAndTesting",
] as const;

export function RepositoryOnboardingPanel({ repositoryId }: { repositoryId: string }) {
  const [guide, setGuide] = useState<RepositoryOnboardingGuide | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedSource, setSelectedSource] = useState<CitationSource | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const generate = async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/repositories/${repositoryId}/onboarding`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        signal: controller.signal,
      });
      const payload: unknown = await response.json();
      if (!response.ok) {
        const message = typeof payload === "object" && payload !== null && "error" in payload && typeof payload.error === "string"
          ? payload.error
          : "Unable to generate onboarding guide.";
        throw new Error(message);
      }
      setGuide(payload as RepositoryOnboardingGuide);
      setSelectedSource(null);
    } catch (caught) {
      if (caught instanceof Error && caught.name === "AbortError") return;
      setError(caught instanceof Error ? caught.message : "Unable to generate onboarding guide.");
    } finally {
      if (controllerRef.current === controller) setLoading(false);
    }
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-slate-50 p-3 sm:p-5 lg:p-6">
      <div className="mx-auto w-full max-w-6xl space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <div>
            <h1 className="text-lg font-semibold text-slate-900">Repository onboarding</h1>
            <p className="mt-1 text-sm text-slate-600">A source-grounded guide for exploring this repository.</p>
          </div>
          <button
            type="button"
            onClick={generate}
            disabled={loading}
            className="inline-flex min-h-10 items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-wait disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            {loading ? "Generating guide…" : guide ? "Regenerate guide" : "Generate onboarding guide"}
          </button>
        </header>

        {loading && (
          <div role="status" className="rounded-xl border border-blue-100 bg-blue-50 p-4 text-sm text-blue-800">
            Gathering bounded code and structural evidence, then generating the guide…
          </div>
        )}
        {error && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
            <span>{error}</span>
            <button type="button" onClick={generate} disabled={loading} className="rounded-md border border-rose-200 bg-white px-3 py-1.5 font-medium hover:bg-rose-100 disabled:opacity-60">Retry</button>
          </div>
        )}

        {!guide && !loading && !error && (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center">
            <p className="font-medium text-slate-800">Start with an evidence-grounded guide</p>
            <p className="mt-1 text-sm text-slate-500">The guide uses the active indexed generation and does not persist generated content.</p>
          </div>
        )}

        {guide && (
          <>
            {guide.insufficientEvidence && (
              <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                There was not enough indexed source evidence to generate repository-specific explanations. Structural records and limitations are shown below where available.
              </div>
            )}
            <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_300px]">
              <div className="min-w-0 space-y-4">
                {SECTION_ORDER.map((key) => {
                  const section = guide.sections[key];
                  return (
                    <section key={key} className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
                      <h2 className="text-sm font-semibold text-slate-900">{section.title}</h2>
                      <div className="mt-3">
                        <CitedAnswer answer={section.content} sources={guide.sources} selectedSource={selectedSource} onSelectSource={setSelectedSource} showSources={false} />
                      </div>
                    </section>
                  );
                })}

                <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
                  <h2 className="text-sm font-semibold text-slate-900">Observed structural evidence</h2>
                  <p className="mt-1 text-xs text-slate-500">Graph facts are kept separate from generated, source-cited explanations.</p>
                  <p className="mt-3 text-xs font-medium text-slate-600">Directories</p>
                  {guide.structuralEvidence.directories.length ? (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {guide.structuralEvidence.directories.map((directory) => <code key={directory} className="max-w-full break-all rounded bg-slate-100 px-2 py-1 text-xs text-slate-700">{directory}</code>)}
                    </div>
                  ) : <p className="mt-1 text-sm text-slate-500">No directory evidence is available.</p>}
                  <p className="mt-4 text-xs font-medium text-slate-600">Recorded relationships</p>
                  {guide.structuralEvidence.relationships.length ? (
                    <ul className="mt-2 space-y-2">
                      {guide.structuralEvidence.relationships.map((edge) => (
                        <li key={edge.id} className="break-words rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                          <span className="font-medium">{edge.source.name}</span> <span className="rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[10px] text-blue-700">{edge.relationshipType}</span> <span className="font-medium">{edge.destination.name}</span>
                          <span className="mt-1 block font-mono text-[11px] text-slate-500">{edge.filePath}:{edge.startLine}-{edge.endLine}</span>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="mt-1 text-sm text-slate-500">No structural relationships are available.</p>}
                </section>

                {guide.limitations.length > 0 && (
                  <section aria-label="Onboarding limitations" className="rounded-xl border border-amber-200 bg-amber-50 p-4">
                    <h2 className="text-sm font-semibold text-amber-950">Evidence limitations</h2>
                    <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-amber-900">
                      {guide.limitations.map((limitation) => <li key={limitation}>{limitation}</li>)}
                    </ul>
                  </section>
                )}

                {guide.sources.length > 0 && (
                  <section aria-label="Onboarding sources" className="rounded-xl border border-slate-200 bg-white p-4">
                    <h2 className="text-sm font-semibold text-slate-900">Sources</h2>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {guide.sources.map((source) => {
                        const selected = selectedSource?.index === source.index;
                        return <button key={`${source.index}-${source.filePath}-${source.startLine}`} type="button" onClick={() => setSelectedSource(source)} aria-pressed={selected} className={`max-w-full rounded-md border px-2.5 py-1.5 text-left text-xs ${selected ? "border-blue-500 bg-blue-50 text-blue-800" : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"}`}><span className="mr-1.5 font-mono font-semibold">[Source {source.index}]</span><span className="break-all font-mono">{source.filePath}</span><span className="ml-1 text-slate-500">L{source.startLine}-{source.endLine}</span></button>;
                      })}
                    </div>
                  </section>
                )}
              </div>
              {selectedSource && <div className="h-[min(28rem,60vh)] min-h-0"><SourceDetailPanel source={selectedSource} onClose={() => setSelectedSource(null)} /></div>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
