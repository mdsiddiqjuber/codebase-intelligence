"use client";

import Link from "next/link";
import { useState } from "react";
import {
  formatIsoDate,
  getRepositoryStatusInfo,
  type RepositorySummary,
} from "@/lib/repositories/types";
import { StatusBadge } from "@/components/ui/status-badge";

export function RepositoryList({
  repositories,
}: {
  repositories: RepositorySummary[];
}) {
  const [search, setSearch] = useState("");

  const normalizedSearch = search.trim().toLowerCase();
  const filtered = normalizedSearch
    ? repositories.filter(
        (repo) =>
          repo.name.toLowerCase().includes(normalizedSearch) ||
          repo.owner.toLowerCase().includes(normalizedSearch)
      )
    : repositories;

  if (repositories.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 bg-white p-12 text-center shadow-2xs">
        <h2 className="text-base font-semibold text-slate-900">
          No repositories registered yet
        </h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-slate-600">
          Import and ingest a GitHub repository via the backend API to start
          exploring its codebase with AI.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative max-w-sm flex-1">
          <label htmlFor="repo-filter" className="sr-only">
            Filter repositories
          </label>
          <input
            id="repo-filter"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Filter by owner or repository name..."
            className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
          />
        </div>
        <p className="text-xs font-medium text-slate-500">
          {filtered.length} of {repositories.length}{" "}
          {repositories.length === 1 ? "repository" : "repositories"}
        </p>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
          <p className="text-sm text-slate-600">
            No repositories match &ldquo;{search.trim()}&rdquo;.
          </p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {filtered.map((repo) => {
            const statusInfo = getRepositoryStatusInfo(repo);
            const lastIndexed = formatIsoDate(repo.lastIndexedAt);
            const ingestion = repo.latestIngestion;
            const hasProgress =
              ingestion !== null && ingestion.totalFiles > 0;
            const progressPct = hasProgress
              ? Math.min(
                  100,
                  Math.round(
                    (ingestion.completedFiles / ingestion.totalFiles) * 100
                  )
                )
              : null;

            return (
              <article
                key={repo.id}
                className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 shadow-2xs transition-shadow hover:shadow-sm"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-slate-500">
                        {repo.owner}
                      </p>
                      <h2 className="mt-0.5 truncate text-base font-semibold text-slate-900">
                        {repo.name}
                      </h2>
                    </div>
                    <StatusBadge status={statusInfo} />
                  </div>

                  <div className="mt-4 space-y-2 text-xs text-slate-600">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500">Branch</span>
                      <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-slate-700">
                        {repo.defaultBranch}
                      </span>
                    </div>

                    {lastIndexed && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500">Last indexed</span>
                        <span className="font-medium text-slate-700">
                          {lastIndexed}
                        </span>
                      </div>
                    )}

                    {hasProgress && progressPct !== null && (
                      <div className="pt-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-slate-500">Ingestion</span>
                          <span className="font-medium text-slate-700">
                            {ingestion.completedFiles}/{ingestion.totalFiles}{" "}
                            files · {ingestion.indexedChunks} chunks
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                          <div
                            className={`h-full rounded-full ${
                              statusInfo.tone === "red"
                                ? "bg-red-500"
                                : "bg-blue-600"
                            }`}
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                        {ingestion.failedFiles > 0 && (
                          <p className="mt-1 text-xs text-red-600">
                            {ingestion.failedFiles} failed{" "}
                            {ingestion.failedFiles === 1 ? "file" : "files"}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <div className="mt-5 flex items-center justify-between gap-3 border-t border-slate-100 pt-4">
                  <a
                    href={repo.githubUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs font-medium text-slate-500 hover:text-slate-800"
                  >
                    GitHub ↗
                  </a>
                  <Link
                    href={`/repositories/${repo.id}`}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white shadow-2xs transition-colors hover:bg-blue-700"
                  >
                    Ask AI
                    <span aria-hidden="true">→</span>
                  </Link>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
