import { NextResponse, type NextRequest } from "next/server.js";

type SessionUpdate = (request: NextRequest) => Promise<{
  response: NextResponse;
  user: unknown | null;
}>;

type RedirectResolver = (
  pathname: string,
  search: string,
  isAuthenticated: boolean
) => string | null;
type ProtectedPathResolver = (pathname: string) => boolean;

/** Shared by the Next.js proxy and route-level tests. */
export async function handleProxyRequest(
  request: NextRequest,
  updateSession: SessionUpdate,
  getPageAuthRedirect: RedirectResolver,
  isProtectedApplicationPath: ProtectedPathResolver
) {
  const pathname = request.nextUrl.pathname;
  if (pathname.startsWith("/auth/callback") || pathname.startsWith("/auth/logout")) {
    return NextResponse.next();
  }

  const { response, user } = await updateSession(request);
  if (isProtectedApplicationPath(pathname)) {
    response.headers.set("Cache-Control", "private, no-store, max-age=0");
  }

  const redirectPath = getPageAuthRedirect(
    pathname,
    request.nextUrl.search,
    Boolean(user)
  );
  if (!redirectPath) return response;

  const redirectResponse = NextResponse.redirect(
    new URL(redirectPath, request.url)
  );
  redirectResponse.headers.set("Cache-Control", "private, no-store, max-age=0");
  response.cookies.getAll().forEach((cookie) => redirectResponse.cookies.set(cookie));
  return redirectResponse;
}
