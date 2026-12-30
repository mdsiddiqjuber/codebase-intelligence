import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server.js";

type LogoutClient = {
  auth: { signOut: (options?: { scope?: "global" }) => Promise<{ error: unknown | null }> };
};

type LogoutClientFactory = (
  request: NextRequest,
  response: NextResponse
) => LogoutClient;

export async function handleLogoutRequest(
  request: NextRequest,
  createClient: LogoutClientFactory = createLogoutClient
) {
  const destination = new URL("/login", request.url);
  const response = NextResponse.redirect(destination, { status: 303 });
  response.headers.set("Cache-Control", "private, no-store, max-age=0");

  try {
    const supabase = createClient(request, response);
    const { error } = await supabase.auth.signOut({ scope: "global" });
    if (!error) return response;
  } catch {
    // Do not expose provider details. Any cookie updates already produced by
    // Supabase are still copied to the error response below.
  }

  const failure = NextResponse.json(
    { error: "Sign out could not be confirmed. Please try again." },
    { status: 502, headers: { "Cache-Control": "private, no-store, max-age=0" } }
  );
  response.cookies.getAll().forEach((cookie) => failure.cookies.set(cookie));
  return failure;
}

export async function POST(request: NextRequest) {
  return handleLogoutRequest(request);
}

function createLogoutClient(request: NextRequest, response: NextResponse): LogoutClient {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!supabaseUrl || !publishableKey) {
    throw new Error("Supabase server authentication is not configured");
  }

  return createServerClient(supabaseUrl, publishableKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value, options }) => {
          response.cookies.set(name, value, options);
        });
      },
    },
  });
}
