export function LogoutButton({ className = "" }: { className?: string }) {
  return (
    <form action="/auth/logout" method="post" className={className}>
      <button
        type="submit"
        className="w-full rounded-lg px-3 py-2 text-left text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
      >
        Sign out
      </button>
    </form>
  );
}
