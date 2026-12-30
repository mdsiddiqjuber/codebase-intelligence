"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { LogoutButton } from "@/components/auth/logout-button";
import {
  getRepositoryStatusInfo,
  type RepositorySummary,
} from "@/lib/repositories/types";

interface AppShellProps {
  repositories: RepositorySummary[];
  children: ReactNode;
}

const DOT_COLOR: Record<string, string> = {
  emerald: "bg-emerald-500",
  blue: "bg-blue-500",
  amber: "bg-amber-500",
  red: "bg-red-500",
  slate: "bg-slate-400",
};

function SidebarContent({
  repositories,
  pathname,
  onNavigate,
}: {
  repositories: RepositorySummary[];
  pathname: string;
  onNavigate?: () => void;
}) {
  const isDashboard = pathname === "/dashboard";

  return (
    <div className="flex h-full flex-col bg-white">
      <div className="flex h-14 items-center gap-2.5 border-b border-slate-200 px-4">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-sm font-semibold text-white shadow-xs">
          CI
        </div>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold tracking-tight text-slate-900">
            Codebase Intelligence
          </p>
        </div>
      </div>

      <nav
        aria-label="Primary navigation"
        className="flex-1 overflow-y-auto px-3 py-4"
      >
        <div className="space-y-1">
          <Link
            href="/dashboard"
            onClick={onNavigate}
            className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
              isDashboard
                ? "bg-blue-50 text-blue-700"
                : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            <svg
              className="h-4 w-4 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <rect x="3" y="3" width="7" height="7" rx="1" />
              <rect x="14" y="3" width="7" height="7" rx="1" />
              <rect x="3" y="14" width="7" height="7" rx="1" />
              <rect x="14" y="14" width="7" height="7" rx="1" />
            </svg>
            Dashboard
          </Link>
        </div>

        <div className="mt-6">
          <p className="px-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
            Repositories
          </p>
          {repositories.length === 0 ? (
            <p className="mt-2 px-3 text-xs text-slate-500">
              No repositories registered
            </p>
          ) : (
            <ul className="mt-2 space-y-1">
              {repositories.map((repo) => {
                const href = `/repositories/${repo.id}`;
                const active = pathname === href;
                const statusInfo = getRepositoryStatusInfo(repo);
                return (
                  <li key={repo.id}>
                    <Link
                      href={href}
                      onClick={onNavigate}
                      className={`flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm transition-colors ${
                        active
                          ? "bg-blue-50 font-medium text-blue-700"
                          : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"
                      }`}
                    >
                      <span className="truncate">
                        {repo.owner}/{repo.name}
                      </span>
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${DOT_COLOR[statusInfo.tone]}`}
                        title={statusInfo.label}
                        aria-label={statusInfo.label}
                      />
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </nav>
      <div className="border-t border-slate-200 p-3">
        <LogoutButton />
      </div>
    </div>
  );
}

export function AppShell({ repositories, children }: AppShellProps) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    if (!mobileOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMobileOpen(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileOpen]);

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Desktop sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-slate-200 bg-white lg:block">
        <div className="sticky top-0 h-screen">
          <SidebarContent repositories={repositories} pathname={pathname} />
        </div>
      </aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <button
            type="button"
            className="fixed inset-0 bg-slate-900/30 backdrop-blur-xs"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation menu"
          />
          <div className="relative z-10 w-72 max-w-[85vw] border-r border-slate-200 bg-white shadow-xl">
            <SidebarContent
              repositories={repositories}
              pathname={pathname}
              onNavigate={() => setMobileOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Main area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-slate-200 bg-white/95 px-4 backdrop-blur-xs lg:hidden">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-expanded={mobileOpen}
            aria-label="Open navigation menu"
            className="inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white p-2 text-slate-700 hover:bg-slate-50"
          >
            <svg
              className="h-5 w-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d="M4 6h16M4 12h16M4 18h16" strokeLinecap="round" />
            </svg>
          </button>
          <Link
            href="/dashboard"
            className="text-sm font-semibold tracking-tight text-slate-900"
          >
            Codebase Intelligence
          </Link>
          <LogoutButton className="w-20" />
        </header>

        <main className="min-h-0 min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}
