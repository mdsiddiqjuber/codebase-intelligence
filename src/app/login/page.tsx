import type { Metadata } from "next";
import { LoginForm } from "./login-form";
import { getSafeNextPath } from "@/lib/auth/routing";

export const metadata: Metadata = { title: "Sign in · Codebase Intelligence" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const rawNext = Array.isArray(params.next) ? params.next[0] : params.next;
  const error = Array.isArray(params.error) ? params.error[0] : params.error;

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12">
      <section className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 shadow-sm sm:p-9">
        <div className="mb-8 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-600 text-base font-semibold text-white shadow-xs">CI</div>
          <div>
            <p className="text-sm font-semibold tracking-tight text-slate-900">Codebase Intelligence</p>
            <p className="mt-0.5 text-xs text-slate-500">Understand your codebase with confidence</p>
          </div>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Welcome back</h1>
        <p className="mt-2 text-sm text-slate-600">Sign in to explore and investigate your repositories.</p>
        <div className="mt-7">
          <LoginForm nextPath={getSafeNextPath(rawNext)} hasCallbackError={error === "auth_callback_failed"} />
        </div>
        <p className="mt-6 text-center text-xs leading-5 text-slate-500">Continue securely with your Google account.</p>
      </section>
    </main>
  );
}
