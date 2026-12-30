export const DEFAULT_AUTHENTICATED_PATH = "/dashboard";

export function getSafeNextPath(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return DEFAULT_AUTHENTICATED_PATH;
  }

  try {
    const parsed = new URL(value, "https://codebase-intelligence.invalid");
    if (parsed.origin !== "https://codebase-intelligence.invalid") {
      return DEFAULT_AUTHENTICATED_PATH;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return DEFAULT_AUTHENTICATED_PATH;
  }
}

export function isProtectedApplicationPath(pathname: string): boolean {
  return pathname === "/" || pathname === "/dashboard" ||
    pathname.startsWith("/dashboard/") || pathname === "/repositories" ||
    pathname.startsWith("/repositories/");
}

export function getLoginPath(nextPath: string): string {
  const safePath = getSafeNextPath(nextPath);
  return `/login?next=${encodeURIComponent(safePath)}`;
}

export function getOAuthCallbackPath(nextPath: string): string {
  const safePath = getSafeNextPath(nextPath);
  return `/auth/callback?next=${encodeURIComponent(safePath)}`;
}

export function getPageAuthRedirect(
  pathname: string,
  search: string,
  isAuthenticated: boolean
): string | null {
  if (pathname === "/login" && isAuthenticated) {
    const params = new URLSearchParams(search);
    return getSafeNextPath(params.get("next"));
  }
  if (isProtectedApplicationPath(pathname) && !isAuthenticated) {
    return getLoginPath(`${pathname}${search}`);
  }
  return null;
}

export interface ProtectedPageAuthState {
  user: unknown | null;
  redirectTo: string | null;
}

/** Fail closed when Supabase cannot verify the user for a protected page. */
export async function resolveProtectedPageAuth(
  nextPath: string,
  getUser: () => Promise<{ user: unknown | null; error?: unknown }>
): Promise<ProtectedPageAuthState> {
  try {
    const { user, error } = await getUser();
    if (!error && user) return { user, redirectTo: null };
  } catch {
    // Auth failures must never allow protected server data to render.
  }
  return { user: null, redirectTo: getLoginPath(nextPath) };
}
