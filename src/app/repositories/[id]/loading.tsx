export default function RepositoryLoading() {
  return (
    <div className="flex min-h-screen bg-slate-50">
      <div className="hidden w-64 shrink-0 border-r border-slate-200 bg-white p-4 lg:block">
        <div className="h-8 w-44 animate-pulse rounded-md bg-slate-200" />
        <div className="mt-8 space-y-2">
          <div className="h-8 w-full animate-pulse rounded-lg bg-slate-100" />
          <div className="h-8 w-full animate-pulse rounded-lg bg-slate-100" />
        </div>
      </div>

      <div className="flex flex-1 flex-col">
        <div className="border-b border-slate-200 bg-white px-6 py-4">
          <div className="h-3 w-28 animate-pulse rounded bg-slate-100" />
          <div className="mt-2 h-6 w-52 animate-pulse rounded bg-slate-200" />
        </div>
        <div className="flex-1 p-6">
          <div className="mx-auto max-w-3xl rounded-xl border border-slate-200 bg-white p-8">
            <div className="h-5 w-64 animate-pulse rounded bg-slate-200" />
            <div className="mt-3 h-4 w-full animate-pulse rounded bg-slate-100" />
            <div className="mt-6 grid gap-2 sm:grid-cols-2">
              <div className="h-10 animate-pulse rounded-lg bg-slate-100" />
              <div className="h-10 animate-pulse rounded-lg bg-slate-100" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
