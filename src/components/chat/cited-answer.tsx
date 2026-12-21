"use client";

import { parseAnswerSegments } from "@/lib/chat/citations";
import type { CitationSource } from "@/services/rag/types";

interface CitedAnswerProps {
  answer: string;
  sources: CitationSource[];
  selectedSource: CitationSource | null;
  onSelectSource: (source: CitationSource) => void;
  showSources?: boolean;
}

export function CitedAnswer({
  answer,
  sources,
  selectedSource,
  onSelectSource,
  showSources = true,
}: CitedAnswerProps) {
  const segments = parseAnswerSegments(answer, sources);

  return (
    <div className="space-y-3">
      <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
        {segments.map((segment, idx) => {
          if (segment.type === "text") {
            return <span key={idx}>{segment.text}</span>;
          }

          const source = segment.source;
          if (!source) {
            return (
              <span
                key={idx}
                className="mx-0.5 inline-flex items-center rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-600"
              >
                {segment.label}
              </span>
            );
          }

          const isSelected =
            selectedSource?.index === source.index &&
            selectedSource.filePath === source.filePath &&
            selectedSource.startLine === source.startLine;

          return (
            <button
              key={idx}
              type="button"
              onClick={() => onSelectSource(source)}
              aria-pressed={isSelected}
              title={`${source.filePath}:${source.startLine}-${source.endLine}`}
              className={`mx-0.5 inline-flex items-center rounded px-1.5 py-0.5 font-mono text-xs font-medium transition-colors ${
                isSelected
                  ? "bg-blue-600 text-white"
                  : "bg-blue-50 text-blue-700 hover:bg-blue-100"
              }`}
            >
              {segment.label}
            </button>
          );
        })}
      </div>

      {showSources && sources.length > 0 && (
        <div className="border-t border-slate-100 pt-2.5">
          <p className="mb-1.5 text-xs font-medium text-slate-500">
            Retrieved sources
          </p>
          <div className="flex flex-wrap gap-1.5">
            {sources.map((source) => {
              const isSelected =
                selectedSource?.index === source.index &&
                selectedSource.filePath === source.filePath &&
                selectedSource.startLine === source.startLine;

              return (
                <button
                  key={`${source.index}-${source.filePath}-${source.startLine}`}
                  type="button"
                  onClick={() => onSelectSource(source)}
                  aria-pressed={isSelected}
                  className={`inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-left text-xs transition-colors ${
                    isSelected
                      ? "border-blue-600 bg-blue-50 text-blue-800"
                      : "border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 hover:bg-slate-100"
                  }`}
                >
                  <span className="font-mono font-semibold text-blue-700">
                    [{source.index}]
                  </span>
                  <span className="truncate font-mono">{source.filePath}</span>
                  <span className="shrink-0 text-slate-400">
                    L{source.startLine}–{source.endLine}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
