import { NextResponse } from "next/server";
import { resolveOAuthCallback } from "@/lib/auth/oauth-callback";
import { getSafeNextPath } from "@/lib/auth/routing";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function GET(request: Request) {
  const supabase = await createSupabaseServerClient();
  const callbackUrl = new URL(request.url);
  const result = await resolveOAuthCallback(
    callbackUrl.searchParams.get("code"),
    getSafeNextPath(callbackUrl.searchParams.get("next")),
    (code) => supabase.auth.exchangeCodeForSession(code)
  );
  return NextResponse.redirect(new URL(result.destination, request.url));
}
