"use client";

import { useMemo, useState } from "react";
import { buildFileTree, type FileTreeEntry } from "@/lib/graph/explorer-utils";

interface FileTreeProps {
  filePaths: string[];
  selectedPath: string | null;
  onSelect: (filePath: string) => void;
}

function TreeEntries({
  entries,
  selectedPath,
  onSelect,
}: {
  entries: FileTreeEntry[];
  selectedPath: string | null;
  onSelect: (filePath: string) => void;
}) {
  return (
    <ul className="min-w-0 space-y-0.5">
      {entries.map((entry) =>
        entry.kind === "directory" ? (
          <li key={entry.path}>
            <details open>
              <summary className="cursor-pointer truncate rounded-md px-2 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600">
                <span aria-hidden="true" className="mr-1.5 text-slate-400">▸</span>
                {entry.name}
              </summary>
              <div className="ml-2 min-w-0 border-l border-slate-200 pl-2">
                <TreeEntries
                  entries={entry.children}
                  selectedPath={selectedPath}
                  onSelect={onSelect}
                />
              </div>
            </details>
          </li>
        ) : (
          <li key={entry.path}>
            <button
              type="button"
              onClick={() => onSelect(entry.path)}
              aria-current={selectedPath === entry.path ? "page" : undefined}
              className={`w-full truncate rounded-md px-2 py-1.5 text-left font-mono text-[11px] transition-colors focus-visible:outline-2 focus-visible:outline-blue-600 ${
                selectedPath === entry.path
                  ? "bg-blue-50 font-semibold text-blue-700"
                  : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              }`}
              title={entry.path}
            >
              {entry.name}
            </button>
          </li>
        )
      )}
    </ul>
  );
}

export function FileTree({ filePaths, selectedPath, onSelect }: FileTreeProps) {
  const [filter, setFilter] = useState("");
  const tree = useMemo(() => buildFileTree(filePaths, filter), [filePaths, filter]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <label htmlFor="structural-file-filter" className="sr-only">
        Filter files
      </label>
      <input
        id="structural-file-filter"
        type="search"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        placeholder="Filter files..."
        className="mb-2 w-full shrink-0 rounded-md border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
      />
      <div className="subtle-scrollbar min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain" aria-label="Repository files">
        {tree.length ? (
          <TreeEntries entries={tree} selectedPath={selectedPath} onSelect={onSelect} />
        ) : (
          <p className="px-2 py-3 text-xs text-slate-500">
            {filter ? "No files match this filter." : "No structural files are available."}
          </p>
        )}
      </div>
    </div>
  );
}
