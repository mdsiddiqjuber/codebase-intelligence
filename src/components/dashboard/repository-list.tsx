"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  formatIsoDate,
  getRepositoryStatusInfo,
  type RepositorySummary,
} from "@/lib/repositories/types";
import {
  isGitHubRepositoryRegistered,
  normalizeGitHubRepositoryUrl,
} from "@/lib/repositories/github-url";
import { getRepositoryIngestionRetryAction } from "@/lib/repositories/ingestion-retry";
import { closeNativeDialog, openNativeDialog } from "@/lib/ui/native-dialog";
import { StatusBadge } from "@/components/ui/status-badge";

export function RepositoryList({
  repositories,
}: {
  repositories: RepositorySummary[];
}) {
  const router = useRouter();
  const [deletedIds, setDeletedIds] = useState<Set<string>>(() => new Set());
  const repositoryItems = repositories.filter((repository) => !deletedIds.has(repository.id));
  const [search, setSearch] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<RepositorySummary | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletionToken, setDeletionToken] = useState("");
  const dialogRef = useRef<HTMLDialogElement>(null);
  const deletionInFlight = useRef(false);
  const [githubUrl, setGitHubUrl] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [addPhase, setAddPhase] = useState<"idle" | "registering" | "indexing">("idle");
  const [workflowNotice, setWorkflowNotice] = useState<string | null>(null);
  const addInFlight = useRef(false);
  const addDialogRef = useRef<HTMLDialogElement>(null);
  const [retryingIds, setRetryingIds] = useState<Set<string>>(() => new Set());
  const retryInFlight = useRef<Set<string>>(new Set());
  const [retryMessages, setRetryMessages] = useState<Record<string, string>>({});

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (deleteTarget && !dialog.open) dialog.showModal();
    if (!deleteTarget && dialog.open) dialog.close();
  }, [deleteTarget]);

  function openAddDialog() {
    setWorkflowNotice(null);
    setAddError(null);
    setGitHubUrl("");
    openNativeDialog(addDialogRef.current);
  }

  function closeAddDialog() {
    closeNativeDialog(addDialogRef.current, !addInFlight.current);
  }

  async function addRepository(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (addInFlight.current) return;

    const normalizedUrl = normalizeGitHubRepositoryUrl(githubUrl);
    if (!normalizedUrl) {
      setAddError("Enter a GitHub repository URL such as https://github.com/owner/repository.");
      return;
    }
    if (isGitHubRepositoryRegistered(normalizedUrl, repositoryItems)) {
      setAddError("This GitHub repository is already registered.");
      return;
    }

    addInFlight.current = true;
    setAddPhase("registering");
    setAddError(null);
    try {
      const registrationResponse = await fetch("/api/repositories/import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ githubUrl: normalizedUrl }),
      });
      const registrationPayload: unknown = await registrationResponse.json().catch(() => null);
      if (!registrationResponse.ok) {
        const message = registrationPayload && typeof registrationPayload === "object" &&
          "error" in registrationPayload && typeof registrationPayload.error === "string"
          ? registrationPayload.error
          : "Could not add this repository. Please try again.";
        throw new Error(registrationResponse.status === 409
          ? "This GitHub repository is already registered."
          : message);
      }

      const repositoryId = registrationPayload && typeof registrationPayload === "object" &&
        "repository" in registrationPayload && registrationPayload.repository &&
        typeof registrationPayload.repository === "object" && "id" in registrationPayload.repository &&
        typeof registrationPayload.repository.id === "string"
        ? registrationPayload.repository.id
        : null;
      if (!repositoryId) {
        setWorkflowNotice("The repository was added, but its registration response did not include an ID, so ingestion could not be started. Refresh the dashboard to check its status.");
        setGitHubUrl("");
        addInFlight.current = false;
        setAddPhase("idle");
        closeNativeDialog(addDialogRef.current, true);
        router.refresh();
        return;
      }

      router.refresh();
      setAddPhase("indexing");
      let notice = "Repository added. Its current ingestion status is shown on the dashboard.";
      try {
        const ingestionResponse = await fetch(`/api/repositories/${repositoryId}/ingest`, {
          method: "POST",
        });
        const ingestionPayload: unknown = await ingestionResponse.json().catch(() => null);
        const ingestionStatus = ingestionPayload && typeof ingestionPayload === "object" &&
          "status" in ingestionPayload && typeof ingestionPayload.status === "string"
          ? ingestionPayload.status
          : null;
        if (ingestionStatus === "completed") {
          notice = "Repository added and indexing completed.";
        } else if (!ingestionResponse.ok) {
          notice = ingestionStatus
            ? `Repository was added, but ingestion ended with status “${ingestionStatus}”. The repository remains visible with its actual status.`
            : "Repository was added, but ingestion could not be started or confirmed. It remains registered; retry ingestion from its card when eligible.";
        } else if (ingestionStatus) {
          notice = `Repository added. Indexing status: ${ingestionStatus}.`;
        } else {
          notice = "Repository was added, but the ingestion response was incomplete. It remains registered; refresh the dashboard and retry ingestion from its card when eligible.";
        }
      } catch {
        notice = "Repository was added, but ingestion could not be started or confirmed. It remains registered; check its card and retry when eligible.";
      }

      setWorkflowNotice(notice);
      setGitHubUrl("");
      addInFlight.current = false;
      setAddPhase("idle");
      closeNativeDialog(addDialogRef.current, true);
      router.refresh();
    } catch (error) {
      setAddError(error instanceof Error ? error.message : "Could not add this repository. Please try again.");
    } finally {
      addInFlight.current = false;
      setAddPhase("idle");
    }
  }

  async function retryIngestion(repository: RepositorySummary) {
    if (retryInFlight.current.has(repository.id)) return;
    const retryAction = getRepositoryIngestionRetryAction(repository);
    if (!retryAction) return;

    retryInFlight.current.add(repository.id);
    setRetryingIds((current) => new Set(current).add(repository.id));
    setRetryMessages((current) => {
      const next = { ...current };
      delete next[repository.id];
      return next;
    });

    try {
      const response = await fetch(`/api/repositories/${repository.id}/ingest`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        ...(retryAction.action === "resume"
          ? { body: JSON.stringify({ action: "resume", jobId: retryAction.jobId }) }
          : {}),
      });
      const payload: unknown = await response.json().catch(() => null);
      const status = payload && typeof payload === "object" && "status" in payload &&
        typeof payload.status === "string"
        ? payload.status
        : null;
      if (!response.ok) {
        const serverError = payload && typeof payload === "object" &&
          "error" in payload && typeof payload.error === "string"
          ? payload.error
          : null;
        throw new Error(status
          ? `Ingestion finished with status “${status}”. Refreshing the repository status.`
          : serverError ?? "The ingestion retry could not be completed. Please try again.");
      }
      if (!status) {
        throw new Error("The ingestion request returned an unexpected response. Refresh to check the repository status.");
      }
      setRetryMessages((current) => ({
        ...current,
        [repository.id]: status === "completed"
          ? "Ingestion completed."
          : `Ingestion status: ${status}.`,
      }));
    } catch (error) {
      setRetryMessages((current) => ({
        ...current,
        [repository.id]: error instanceof Error
          ? error.message
          : "The ingestion request failed. Refresh to check the repository status.",
      }));
    } finally {
      retryInFlight.current.delete(repository.id);
      setRetryingIds((current) => {
        const next = new Set(current);
        next.delete(repository.id);
        return next;
      });
      router.refresh();
    }
  }

  async function confirmDeletion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!deleteTarget || !deletionToken || deletionInFlight.current) return;
    deletionInFlight.current = true;
    setDeletingId(deleteTarget.id);
    setDeleteError(null);
    try {
      const response = await fetch(`/api/repositories/${deleteTarget.id}`, {
        method: "DELETE",
        headers: { "x-repository-deletion-token": deletionToken },
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const message = payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string"
          ? payload.error
          : "Repository deletion failed. Please try again.";
        throw new Error(message);
      }
      setDeletedIds((current) => new Set(current).add(deleteTarget.id));
      setDeletionToken("");
      setDeleteTarget(null);
      router.refresh();
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Repository deletion failed. Please try again.");
    } finally {
      deletionInFlight.current = false;
      setDeletingId(null);
    }
  }

  const normalizedSearch = search.trim().toLowerCase();
  const filtered = normalizedSearch
    ? repositoryItems.filter(
        (repo) =>
          repo.name.toLowerCase().includes(normalizedSearch) ||
          repo.owner.toLowerCase().includes(normalizedSearch)
      )
    : repositoryItems;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {repositoryItems.length > 0 ? (
          <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:items-center">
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
              {filtered.length} of {repositoryItems.length}{" "}
              {repositoryItems.length === 1 ? "repository" : "repositories"}
            </p>
          </div>
        ) : <span />}
        <button
          type="button"
          onClick={openAddDialog}
          className="inline-flex shrink-0 items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-2xs transition-colors hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
        >
          Add Repository
        </button>
      </div>

      {workflowNotice && (
        <p role="status" className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800">
          {workflowNotice}
        </p>
      )}

      {repositoryItems.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-12 text-center shadow-2xs">
          <h2 className="text-base font-semibold text-slate-900">
            No repositories registered yet
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-slate-600">
            Add a GitHub repository to begin indexing and exploring its codebase.
          </p>
        </div>
      ) : filtered.length === 0 ? (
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
            const retryAction = getRepositoryIngestionRetryAction(repo);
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
                    {retryMessages[repo.id] && (
                      <p role="status" className="rounded-md bg-blue-50 px-2.5 py-2 text-xs text-blue-800">
                        {retryMessages[repo.id]}
                      </p>
                    )}
                  </div>
                </div>

                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                  <a
                    href={repo.githubUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs font-medium text-slate-500 hover:text-slate-800"
                  >
                    GitHub ↗
                  </a>
                  <div className="flex items-center gap-2">
                  {retryAction && (
                    <button
                      type="button"
                      onClick={() => void retryIngestion(repo)}
                      disabled={retryingIds.has(repo.id)}
                      className="rounded-lg border border-blue-200 px-3 py-1.5 text-xs font-medium text-blue-700 transition-colors hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-wait disabled:opacity-60"
                      aria-label={`${retryingIds.has(repo.id) ? "Retrying ingestion for" : "Retry ingestion for"} ${repo.owner}/${repo.name}`}
                    >
                      {retryingIds.has(repo.id) ? "Retrying…" : "Retry Ingestion"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => { setDeleteError(null); setDeletionToken(""); setDeleteTarget(repo); }}
                    className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-700 transition-colors hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600"
                    aria-label={`Delete ${repo.owner}/${repo.name}`}
                  >
                    Delete
                  </button>
                  <Link
                    href={`/repositories/${repo.id}`}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white shadow-2xs transition-colors hover:bg-blue-700"
                  >
                    Ask AI
                    <span aria-hidden="true">→</span>
                  </Link>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <dialog
        ref={dialogRef}
        aria-labelledby="delete-repository-title"
        aria-describedby="delete-repository-description"
        onCancel={(event) => {
          if (deletingId) event.preventDefault();
          else {
            setDeletionToken("");
            setDeleteTarget(null);
          }
        }}
        onClose={() => {
          setDeletionToken("");
          setDeleteTarget(null);
        }}
        className="w-[calc(100%-2rem)] max-w-lg rounded-xl border border-slate-200 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-900/40"
      >
        {deleteTarget && (
          <form onSubmit={confirmDeletion} className="p-5 sm:p-6">
            <h2 id="delete-repository-title" className="text-lg font-semibold">Delete repository?</h2>
            <p id="delete-repository-description" className="mt-2 text-sm text-slate-600">
              Permanently delete <span className="font-semibold text-slate-900">{deleteTarget.owner}/{deleteTarget.name}</span> and its application-indexed data, including code vectors and structural data. This does not delete the GitHub repository.
            </p>
            <label htmlFor="repository-deletion-token" className="mt-4 block text-sm font-medium text-slate-700">
              Deletion authorization token
            </label>
            <input
              id="repository-deletion-token"
              type="password"
              autoComplete="off"
              required
              value={deletionToken}
              onChange={(event) => setDeletionToken(event.target.value)}
              disabled={Boolean(deletingId)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60"
            />
            <p className="mt-1 text-xs text-slate-500">Use the value configured by the application operator. It is sent only with this deletion request.</p>
            {deleteError && <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{deleteError}</p>}
            <div className="mt-6 flex flex-col-reverse justify-end gap-2 sm:flex-row">
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={() => {
                  setDeletionToken("");
                  setDeleteTarget(null);
                }}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50"
              >Cancel</button>
              <button
                type="submit"
                disabled={Boolean(deletingId)}
                className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 disabled:cursor-wait disabled:opacity-60"
              >
                {deletingId === deleteTarget.id ? "Deleting…" : "Permanently delete indexed data"}
              </button>
            </div>
          </form>
        )}
      </dialog>

      <dialog
        ref={addDialogRef}
        aria-labelledby="add-repository-title"
        aria-describedby="add-repository-description"
        onCancel={(event) => {
          event.preventDefault();
          closeAddDialog();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            closeAddDialog();
          }
        }}
        className="[&:not([open])]:hidden fixed inset-0 z-50 m-0 grid h-dvh w-screen max-h-none max-w-none place-items-center overflow-y-auto border-0 bg-slate-900/40 p-4 text-slate-900 backdrop:bg-transparent"
      >
        <div className="max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white text-slate-900 shadow-xl">
          <form onSubmit={addRepository} className="p-5 sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <h2 id="add-repository-title" className="text-lg font-semibold">Add a GitHub repository</h2>
              <button
                type="button"
                aria-label="Close add repository dialog"
                disabled={addPhase !== "idle"}
                onClick={closeAddDialog}
                className="-mr-2 -mt-2 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-xl leading-none text-slate-500 hover:bg-slate-100 hover:text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span aria-hidden="true">×</span>
              </button>
            </div>
            <p id="add-repository-description" className="mt-2 text-sm text-slate-600">
              Enter a public GitHub repository URL. The default branch will be selected automatically, then indexing will start.
            </p>
            <label htmlFor="github-repository-url" className="mt-5 block text-sm font-medium text-slate-700">
              GitHub repository URL
            </label>
            <input
              id="github-repository-url"
              type="url"
              inputMode="url"
              autoComplete="url"
              required
              value={githubUrl}
              onChange={(event) => setGitHubUrl(event.target.value)}
              placeholder="https://github.com/owner/repository"
              disabled={addPhase !== "idle"}
              aria-invalid={Boolean(addError)}
              aria-describedby={addError ? "github-repository-url-error" : undefined}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60"
            />
            {addError && <p id="github-repository-url-error" role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{addError}</p>}
            <div className="mt-6 flex flex-col-reverse justify-end gap-2 sm:flex-row">
              <button
                type="button"
                disabled={addPhase !== "idle"}
                onClick={closeAddDialog}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50"
              >Cancel</button>
              <button
                type="submit"
                disabled={addPhase !== "idle"}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-wait disabled:opacity-60"
              >
                {addPhase === "registering" ? "Adding…" : addPhase === "indexing" ? "Starting indexing…" : "Add and index"}
              </button>
            </div>
          </form>
        </div>
      </dialog>
    </div>
  );
}
