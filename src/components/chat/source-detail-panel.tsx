"use client";

import { useState } from "react";
import type { CitationSource } from "@/services/rag/types";

interface SourceDetailPanelProps {
  source: CitationSource;
  onClose: () => void;
}

export function SourceDetailPanel({ source, onClose }: SourceDetailPanelProps) {
  const [copied, setCopied] = useState(false);

  const handleCopyPath = async () => {
    try {
      await navigator.clipboard.writeText(source.filePath);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  };

  return (
    <aside
      aria-label="Source details"
      className="flex h-full flex-col rounded-xl border border-slate-200 bg-white shadow-xs"
    >
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="rounded bg-blue-50 px-2 py-0.5 font-mono text-xs font-semibold text-blue-700">
            Source {source.index}
          </span>
          <h2 className="text-sm font-semibold text-slate-900">
            Citation Details
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close source details"
          className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <svg
            className="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M18 6L6 18M6 6l12 12" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4 text-sm">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-400">
            File Path
          </p>
          <div className="mt-1 flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
            <code className="break-all font-mono text-xs text-slate-800">
              {source.filePath}
            </code>
            <button
              type="button"
              onClick={handleCopyPath}
              className="shrink-0 rounded border border-slate-200 bg-white px-2 py-0.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
            >
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-3">
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
            <dt className="text-xs font-medium text-slate-500">Line Range</dt>
            <dd className="mt-1 font-mono text-sm font-semibold text-slate-900">
              {source.startLine}–{source.endLine}
            </dd>
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
            <dt className="text-xs font-medium text-slate-500">
              Retrieval Score
            </dt>
            <dd className="mt-1 font-mono text-sm font-semibold text-slate-900">
              {source.score.toFixed(4)}
            </dd>
          </div>

          <div className="col-span-2 rounded-lg border border-slate-200 bg-slate-50/70 p-3">
            <dt className="text-xs font-medium text-slate-500">Symbol</dt>
            <dd className="mt-1 flex flex-wrap items-center gap-2">
              <code className="break-all font-mono text-sm font-semibold text-slate-900">
                {source.symbolName || "Unnamed symbol"}
              </code>
              {source.symbolType && (
                <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-xs font-medium text-slate-600">
                  {source.symbolType}
                </span>
              )}
            </dd>
          </div>
        </dl>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
          Full source-file browsing is not enabled in this milestone. Use the
          file path and line range above to inspect the exact definition in the
          repository.
        </div>
      </div>
    </aside>
  );
}
