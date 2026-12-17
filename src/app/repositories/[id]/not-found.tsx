import Link from "next/link";

export default function RepositoryNotFound() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 text-center shadow-xs">
        <h1 className="text-base font-semibold text-slate-900">
          Repository not found
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          The requested repository does not exist or could not be found.
        </p>
        <Link
          href="/dashboard"
          className="mt-5 inline-flex items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
        >
          Back to Dashboard
        </Link>
      </div>
    </div>
  );
}
