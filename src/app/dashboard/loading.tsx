export default function DashboardLoading() {
  return (
    <div className="flex min-h-screen bg-slate-50">
      <div className="hidden w-64 shrink-0 border-r border-slate-200 bg-white p-4 lg:block">
        <div className="h-8 w-44 animate-pulse rounded-md bg-slate-200" />
        <div className="mt-8 space-y-2">
          <div className="h-8 w-full animate-pulse rounded-lg bg-slate-100" />
          <div className="h-8 w-full animate-pulse rounded-lg bg-slate-100" />
          <div className="h-8 w-3/4 animate-pulse rounded-lg bg-slate-100" />
        </div>
      </div>

      <div className="flex-1 px-4 py-8 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-6xl">
          <div className="mb-6 border-b border-slate-200 pb-5">
            <div className="h-7 w-40 animate-pulse rounded-md bg-slate-200" />
            <div className="mt-2 h-4 w-80 max-w-full animate-pulse rounded-md bg-slate-100" />
          </div>

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 6 }).map((_, index) => (
              <div
                key={index}
                className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs"
              >
                <div className="flex items-start justify-between">
                  <div className="space-y-2">
                    <div className="h-3 w-20 animate-pulse rounded bg-slate-100" />
                    <div className="h-5 w-36 animate-pulse rounded bg-slate-200" />
                  </div>
                  <div className="h-5 w-16 animate-pulse rounded-full bg-slate-100" />
                </div>
                <div className="mt-5 space-y-2">
                  <div className="h-3 w-full animate-pulse rounded bg-slate-100" />
                  <div className="h-3 w-4/5 animate-pulse rounded bg-slate-100" />
                </div>
                <div className="mt-6 flex items-center justify-between border-t border-slate-100 pt-4">
                  <div className="h-4 w-16 animate-pulse rounded bg-slate-100" />
                  <div className="h-7 w-20 animate-pulse rounded-lg bg-slate-200" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
