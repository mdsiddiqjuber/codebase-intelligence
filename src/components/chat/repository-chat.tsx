"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { StatusBadge } from "@/components/ui/status-badge";
import {
  getRepositoryStatusInfo,
  type RepositorySummary,
} from "@/lib/repositories/types";
import type { CitationSource, RepositoryAnswer } from "@/services/rag/types";
import { CitedAnswer } from "./cited-answer";
import { SourceDetailPanel } from "./source-detail-panel";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources?: CitationSource[];
}

const EXAMPLE_QUESTIONS = [
  "How is this repository structured?",
  "Where are the main functions or utilities defined?",
  "How does error handling work in this codebase?",
  "Which files handle data processing or configuration?",
];

export function RepositoryChat({
  repository,
}: {
  repository: RepositorySummary;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [selectedSource, setSelectedSource] = useState<CitationSource | null>(
    null
  );

  const formRef = useRef<HTMLFormElement | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const submittingRef = useRef(false);
  const messageSeqRef = useRef(0);

  const statusInfo = getRepositoryStatusInfo(repository);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isLoading]);

  useEffect(() => {
    if (!selectedSource) return;

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setSelectedSource(null);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedSource]);

  const submitQuestion = async (rawQuestion: string) => {
    const trimmed = rawQuestion.trim();
    if (!trimmed || isLoading || submittingRef.current) {
      return;
    }

    submittingRef.current = true;
    setIsLoading(true);
    setErrorMessage(null);

    messageSeqRef.current += 1;
    const userMessage: ChatMessage = {
      id: `user-${messageSeqRef.current}`,
      role: "user",
      content: trimmed,
    };

    setMessages((prev) => [...prev, userMessage]);
    setInput("");

    try {
      const response = await fetch(`/api/repositories/${repository.id}/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: trimmed }),
      });

      const payload = (await response.json().catch(() => null)) as
        | (RepositoryAnswer & { error?: never })
        | { error?: string }
        | null;

      if (!response.ok) {
        const message =
          payload && "error" in payload && typeof payload.error === "string"
            ? payload.error
            : `Request failed with status ${response.status}`;
        setErrorMessage(message);
        return;
      }

      if (
        !payload ||
        !("answer" in payload) ||
        typeof payload.answer !== "string" ||
        !Array.isArray(payload.sources)
      ) {
        setErrorMessage("Received an unexpected response from the server.");
        return;
      }

      messageSeqRef.current += 1;
      const assistantMessage: ChatMessage = {
        id: `assistant-${messageSeqRef.current}`,
        role: "assistant",
        content: payload.answer,
        sources: payload.sources,
      };

      setMessages((prev) => [...prev, assistantMessage]);
    } catch {
      setErrorMessage(
        "Unable to reach the server. Please check your connection and try again."
      );
    } finally {
      submittingRef.current = false;
      setIsLoading(false);
    }
  };

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitQuestion(input);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (event.nativeEvent.isComposing || event.keyCode === 229) {
        return;
      }
      formRef.current?.requestSubmit();
    }
  };

  return (
    <div className="flex h-[calc(100vh-3.5rem)] flex-col lg:h-screen">
      {/* Header */}
      <header className="shrink-0 border-b border-slate-200 bg-white px-4 py-3.5 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <Link href="/dashboard" className="hover:text-slate-800">
                ← Dashboard
              </Link>
              <span aria-hidden="true">/</span>
              <span className="truncate">{repository.owner}</span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2.5">
              <h1 className="truncate text-lg font-semibold tracking-tight text-slate-900">
                {repository.name}
              </h1>
              <StatusBadge status={statusInfo} />
              <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600">
                {repository.defaultBranch}
              </span>
            </div>
          </div>

          <a
            href={repository.githubUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            View on GitHub ↗
          </a>
        </div>
      </header>

      {/* Body: Chat + Optional Citation Detail Panel */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Conversation thread */}
          <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
            <div className="mx-auto max-w-3xl space-y-5">
              {messages.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-2xs sm:p-8">
                  <h2 className="text-base font-semibold text-slate-900">
                    Ask anything about {repository.owner}/{repository.name}
                  </h2>
                  <p className="mt-1.5 text-sm text-slate-600">
                    Questions are answered using hybrid code retrieval (vector,
                    lexical, and symbol search) with source citations.
                  </p>

                  <div className="mt-5 grid gap-2 sm:grid-cols-2">
                    {EXAMPLE_QUESTIONS.map((example) => (
                      <button
                        key={example}
                        type="button"
                        disabled={isLoading}
                        onClick={() => void submitQuestion(example)}
                        className="rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-left text-xs font-medium text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50/60 hover:text-blue-800 disabled:opacity-50"
                      >
                        {example}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((message) =>
                  message.role === "user" ? (
                    <div key={message.id} className="flex justify-end">
                      <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-blue-600 px-4 py-2.5 text-sm text-white shadow-2xs">
                        <p className="whitespace-pre-wrap">{message.content}</p>
                      </div>
                    </div>
                  ) : (
                    <div key={message.id} className="flex justify-start">
                      <div className="w-full rounded-xl border border-slate-200 bg-white p-4 shadow-2xs sm:p-5">
                        <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                          Codebase Intelligence
                        </p>
                        <CitedAnswer
                          answer={message.content}
                          sources={message.sources ?? []}
                          selectedSource={selectedSource}
                          onSelectSource={setSelectedSource}
                        />
                      </div>
                    </div>
                  )
                )
              )}

              {isLoading && (
                <div className="flex justify-start" aria-live="polite">
                  <div className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600 shadow-2xs">
                    <span
                      className="h-4 w-4 animate-spin rounded-full border-2 border-slate-200 border-t-blue-600"
                      aria-hidden="true"
                    />
                    Searching repository and generating answer...
                  </div>
                </div>
              )}

              {errorMessage && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
                >
                  {errorMessage}
                </div>
              )}

              <div ref={threadEndRef} />
            </div>
          </div>

          {/* Composer */}
          <div className="shrink-0 border-t border-slate-200 bg-white px-4 py-3.5 sm:px-6">
            <form
              ref={formRef}
              onSubmit={handleFormSubmit}
              className="mx-auto max-w-3xl"
            >
              <label htmlFor="chat-question" className="sr-only">
                Ask a question about this repository
              </label>
              <div className="flex items-end gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-2 focus-within:border-blue-500 focus-within:bg-white focus-within:ring-2 focus-within:ring-blue-500/15">
                <textarea
                  id="chat-question"
                  rows={2}
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  onKeyDown={handleKeyDown}
                  placeholder={`Ask a question about ${repository.name}... (Enter to send, Shift+Enter for newline)`}
                  disabled={isLoading}
                  className="max-h-40 min-h-[2.75rem] flex-1 resize-y bg-transparent px-2 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={isLoading || input.trim().length === 0}
                  className="inline-flex shrink-0 items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-2xs transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300"
                >
                  {isLoading ? "Sending..." : "Send"}
                </button>
              </div>
            </form>
          </div>
        </div>

        {/* Desktop Citation Inspector */}
        {selectedSource && (
          <div className="hidden w-96 shrink-0 border-l border-slate-200 bg-slate-50 p-4 xl:block">
            <SourceDetailPanel
              source={selectedSource}
              onClose={() => setSelectedSource(null)}
            />
          </div>
        )}
      </div>

      {/* Mobile / Tablet Citation Modal */}
      {selectedSource && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/30 p-4 backdrop-blur-xs xl:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Citation details"
        >
          <div className="max-h-[80vh] w-full max-w-lg">
            <SourceDetailPanel
              source={selectedSource}
              onClose={() => setSelectedSource(null)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
