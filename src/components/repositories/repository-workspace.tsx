"use client";

import { useState } from "react";
import { RepositoryChat } from "@/components/chat/repository-chat";
import { StructuralGraphExplorer } from "@/components/graph/structural-graph-explorer";
import { RepositoryOnboardingPanel } from "@/components/onboarding/repository-onboarding-panel";
import type { RepositorySummary } from "@/lib/repositories/types";

type WorkspaceView = "chat" | "structure" | "onboarding";

export function RepositoryWorkspace({
  repository,
}: {
  repository: RepositorySummary;
}) {
  const [view, setView] = useState<WorkspaceView>("chat");
  const [hasVisitedStructure, setHasVisitedStructure] = useState(false);
  const [hasVisitedOnboarding, setHasVisitedOnboarding] = useState(false);

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] min-h-0 min-w-0 flex-col overflow-hidden lg:h-screen">
      <nav
        role="tablist"
        aria-label="Repository workspace"
        className="flex h-12 shrink-0 items-center gap-1 border-b border-slate-200 bg-white px-4 sm:px-6"
      >
        <button
          id="workspace-tab-chat"
          type="button"
          role="tab"
          aria-selected={view === "chat"}
          aria-controls="workspace-chat-panel"
          onClick={() => setView("chat")}
          className={`rounded-md px-3 py-1.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-blue-600 ${view === "chat" ? "bg-blue-50 text-blue-700" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"}`}
        >
          AI Chat
        </button>
        <button
          id="workspace-tab-structure"
          type="button"
          role="tab"
          aria-selected={view === "structure"}
          aria-controls="workspace-structure-panel"
          onClick={() => {
            setHasVisitedStructure(true);
            setView("structure");
          }}
          className={`rounded-md px-3 py-1.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-blue-600 ${view === "structure" ? "bg-blue-50 text-blue-700" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"}`}
        >
          Structural Explorer
        </button>
        <button
          id="workspace-tab-onboarding"
          type="button"
          role="tab"
          aria-selected={view === "onboarding"}
          aria-controls="workspace-onboarding-panel"
          onClick={() => {
            setHasVisitedOnboarding(true);
            setView("onboarding");
          }}
          className={`rounded-md px-3 py-1.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-blue-600 ${view === "onboarding" ? "bg-blue-50 text-blue-700" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"}`}
        >
          Onboarding
        </button>
      </nav>

      <div
        id="workspace-chat-panel"
        role="tabpanel"
        aria-labelledby="workspace-tab-chat"
        hidden={view !== "chat"}
        className={`${view === "chat" ? "flex" : "hidden"} min-h-0 min-w-0 flex-1 flex-col overflow-hidden`}
      >
          <RepositoryChat repository={repository} />
      </div>
      {hasVisitedStructure && (
        <div
          id="workspace-structure-panel"
          role="tabpanel"
          aria-labelledby="workspace-tab-structure"
          hidden={view !== "structure"}
          className={`${view === "structure" ? "flex" : "hidden"} min-h-0 min-w-0 flex-1 flex-col overflow-hidden`}
        >
          <StructuralGraphExplorer key={repository.id} repository={repository} />
        </div>
      )}
      {hasVisitedOnboarding && (
        <div
          id="workspace-onboarding-panel"
          role="tabpanel"
          aria-labelledby="workspace-tab-onboarding"
          hidden={view !== "onboarding"}
          className={`${view === "onboarding" ? "flex" : "hidden"} min-h-0 min-w-0 flex-1 flex-col overflow-hidden`}
        >
          <RepositoryOnboardingPanel key={repository.id} repositoryId={repository.id} />
        </div>
      )}
    </div>
  );
}
