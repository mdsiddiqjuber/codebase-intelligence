import { AppShell } from "@/components/layout/app-shell";
import { RepositoryList } from "@/components/dashboard/repository-list";
import { listRepositories } from "@/lib/repositories/queries";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const repositories = await listRepositories();

  return (
    <AppShell repositories={repositories}>
      <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-6 border-b border-slate-200 pb-5">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Repositories
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Select an indexed repository to investigate its codebase and ask
            grounded questions.
          </p>
        </div>

        <RepositoryList repositories={repositories} />
      </div>
    </AppShell>
  );
}
