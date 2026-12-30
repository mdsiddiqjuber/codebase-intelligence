import type { NextRequest } from "next/server.js";
import { handleProxyRequest } from "./src/lib/auth/proxy-handler";
import { getPageAuthRedirect, isProtectedApplicationPath } from "./src/lib/auth/routing";
import { updateSupabaseSession } from "./src/lib/supabase/proxy";

export async function proxy(request: NextRequest) {
  return handleProxyRequest(
    request,
    updateSupabaseSession,
    getPageAuthRedirect,
    isProtectedApplicationPath
  );
}

export const config = {
  matcher: ["/((?!api/|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
