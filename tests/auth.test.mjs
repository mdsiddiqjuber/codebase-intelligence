import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { NextRequest, NextResponse } from "next/server.js";
import { handleLogoutRequest } from "../src/app/auth/logout/route.ts";
import {
  getLoginPath,
  getOAuthCallbackPath,
  getPageAuthRedirect,
  getSafeNextPath,
  isProtectedApplicationPath,
  resolveProtectedPageAuth,
} from "../src/lib/auth/routing.ts";
import { resolveOAuthCallback } from "../src/lib/auth/oauth-callback.ts";
import { handleProxyRequest } from "../src/lib/auth/proxy-handler.ts";

test("auth continuation accepts local paths and rejects external or ambiguous destinations", () => {
  assert.equal(getSafeNextPath("/repositories/abc?tab=graph"), "/repositories/abc?tab=graph");
  assert.equal(getSafeNextPath("https://evil.example/"), "/dashboard");
  assert.equal(getSafeNextPath("//evil.example/"), "/dashboard");
  assert.equal(getSafeNextPath("/\\evil.example"), "/dashboard");
  assert.equal(getLoginPath("/dashboard?x=1"), "/login?next=%2Fdashboard%3Fx%3D1");
  assert.equal(getOAuthCallbackPath("https://evil.example"), "/auth/callback?next=%2Fdashboard");
});

test("application page route matching protects workspace pages without classifying APIs", () => {
  assert.equal(isProtectedApplicationPath("/"), true);
  assert.equal(isProtectedApplicationPath("/dashboard"), true);
  assert.equal(isProtectedApplicationPath("/repositories/a"), true);
  assert.equal(isProtectedApplicationPath("/login"), false);
  assert.equal(isProtectedApplicationPath("/auth/callback"), false);
  assert.equal(isProtectedApplicationPath("/api/repositories/a/ask"), false);
});

test("page auth redirects anonymous users and preserves authenticated access safely", () => {
  assert.equal(getPageAuthRedirect("/dashboard", "?tab=recent", false), "/login?next=%2Fdashboard%3Ftab%3Drecent");
  assert.equal(getPageAuthRedirect("/repositories/abc", "", true), null);
  assert.equal(getPageAuthRedirect("/dashboard", "", true), null);
  assert.equal(getPageAuthRedirect("/login", "?next=%2Frepositories%2Fabc", true), "/repositories/abc");
  assert.equal(getPageAuthRedirect("/login", "?next=https%3A%2F%2Fevil.example", true), "/dashboard");
  assert.equal(getPageAuthRedirect("/api/repositories/abc/ask", "", false), null);
});

test("OAuth callback exchanges valid codes and redirects to the safe local destination", async () => {
  let exchangedCode;
  const result = await resolveOAuthCallback(
    "one-time-code",
    getSafeNextPath("/repositories/abc"),
    async (code) => { exchangedCode = code; return { error: null }; }
  );
  assert.equal(exchangedCode, "one-time-code");
  assert.deepEqual(result, { destination: "/repositories/abc", authenticated: true });
});

test("OAuth callback handles missing code, exchange errors, and thrown failures safely", async () => {
  const missing = await resolveOAuthCallback(
    null,
    getSafeNextPath("/dashboard"),
    async () => ({ error: null })
  );
  assert.equal(missing.authenticated, false);
  assert.equal(missing.destination, "/login?error=auth_callback_failed&next=%2Fdashboard");

  for (const exchange of [
    async () => ({ error: new Error("internal provider detail") }),
    async () => { throw new Error("internal provider detail"); },
  ]) {
    const failed = await resolveOAuthCallback(
      "bad",
      getSafeNextPath("https://evil.example"),
      exchange
    );
    assert.equal(failed.authenticated, false);
    assert.equal(failed.destination, "/login?error=auth_callback_failed&next=%2Fdashboard");
    assert.doesNotMatch(failed.destination, /internal provider detail|evil/);
  }
});

test("proxy and logout route use verified sessions and clear auth cookies", async () => {
  const proxy = await readFile(new URL("../proxy.ts", import.meta.url), "utf8");
  const sessionProxy = await readFile(new URL("../src/lib/supabase/proxy.ts", import.meta.url), "utf8");
  const logout = await readFile(new URL("../src/app/auth/logout/route.ts", import.meta.url), "utf8");
  const callback = await readFile(new URL("../src/app/auth/callback/route.ts", import.meta.url), "utf8");
  assert.match(sessionProxy, /supabase\.auth\.getUser\(\)/);
  assert.match(sessionProxy, /request\.cookies\.set/);
  assert.match(sessionProxy, /response\.cookies\.set/);
  assert.match(proxy, /handleProxyRequest\(/);
  assert.match(proxy, /getPageAuthRedirect,/);
  assert.match(proxy, /api\//);
  assert.match(callback, /exchangeCodeForSession\(code\)/);
  assert.match(logout, /signOut\(\{ scope: "global" \}\)/);
  assert.match(logout, /response\.cookies\.set/);
});

test("actual logout route globally invalidates and clears auth cookies on its redirect response", async () => {
  const request = new NextRequest("https://app.example/auth/logout", { method: "POST" });
  let scope;
  let signOutCalled = false;
  const response = await handleLogoutRequest(request, (_request, routeResponse) => ({
    auth: {
      async signOut(options) {
        signOutCalled = true;
        scope = options.scope;
        routeResponse.cookies.set("sb-example-auth-token", "", {
          path: "/",
          maxAge: 0,
          httpOnly: true,
          sameSite: "lax",
        });
        return { error: null };
      },
    },
  }));

  assert.equal(signOutCalled, true);
  assert.equal(scope, "global");
  assert.equal(response.status, 303);
  assert.equal(new URL(response.headers.get("location")).pathname, "/login");
  assert.match(response.headers.get("set-cookie") ?? "", /sb-example-auth-token/);
  assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
});

test("logout failures stay generic and preserve any Supabase cookie updates", async () => {
  const request = new NextRequest("https://app.example/auth/logout", { method: "POST" });
  const response = await handleLogoutRequest(request, (_request, routeResponse) => ({
    auth: {
      async signOut() {
        routeResponse.cookies.set("sb-example-auth-token", "", { path: "/", maxAge: 0 });
        return { error: new Error("private provider detail") };
      },
    },
  }));
  assert.equal(response.status, 502);
  assert.match(response.headers.get("set-cookie") ?? "", /sb-example-auth-token/);
  assert.doesNotMatch(await response.text(), /private provider detail/);
});

test("a new dashboard request after logout is rejected by the proxy handler", async () => {
  const logoutRequest = new NextRequest("https://app.example/auth/logout", { method: "POST" });
  const logoutResponse = await handleLogoutRequest(logoutRequest, (_request, routeResponse) => ({
    auth: {
      async signOut() {
        routeResponse.cookies.set("sb-example-auth-token", "", { path: "/", maxAge: 0 });
        return { error: null };
      },
    },
  }));

  const dashboardRequest = new NextRequest("https://app.example/dashboard");
  let verified = false;
  const dashboardResponse = await handleProxyRequest(
    dashboardRequest,
    async (request) => {
      verified = true;
      assert.equal(request.cookies.get("sb-example-auth-token"), undefined);
      return { response: NextResponse.next({ request }), user: null };
    },
    getPageAuthRedirect,
    isProtectedApplicationPath
  );

  assert.equal(logoutResponse.status, 303);
  assert.equal(verified, true);
  assert.equal(dashboardResponse.status, 307);
  assert.equal(new URL(dashboardResponse.headers.get("location")).pathname, "/login");
});

test("proxy handler allows verified users and rejects expired or invalid sessions", async () => {
  const request = new NextRequest("https://app.example/dashboard?tab=recent");
  const allowed = await handleProxyRequest(
    request,
    async () => ({ response: NextResponse.next(), user: { id: "verified" } }),
    getPageAuthRedirect,
    isProtectedApplicationPath
  );
  assert.equal(allowed.status, 200);

  for (const user of [null, undefined]) {
    const rejected = await handleProxyRequest(
      request,
      async () => ({ response: NextResponse.next(), user }),
      getPageAuthRedirect,
      isProtectedApplicationPath
    );
    assert.equal(rejected.status, 307);
    assert.equal(new URL(rejected.headers.get("location")).pathname, "/login");
    assert.equal(new URL(rejected.headers.get("location")).searchParams.get("next"), "/dashboard?tab=recent");
  }
});

test("server-rendering guard allows only verified users and redirects expired or invalid sessions", async () => {
  assert.deepEqual(await resolveProtectedPageAuth("/dashboard", async () => ({
    user: { id: "verified" }, error: null,
  })), { user: { id: "verified" }, redirectTo: null });

  for (const getUser of [
    async () => ({ user: null, error: null }),
    async () => ({ user: null, error: new Error("expired session") }),
    async () => { throw new Error("auth request failed"); },
  ]) {
    assert.deepEqual(await resolveProtectedPageAuth("/repositories/repo-id", getUser), {
      user: null,
      redirectTo: "/login?next=%2Frepositories%2Frepo-id",
    });
  }
});

test("dashboard and repository layouts gate server rendering with the verified auth guard", async () => {
  const dashboardLayout = await readFile(new URL("../src/app/dashboard/layout.tsx", import.meta.url), "utf8");
  const repositoriesLayout = await readFile(new URL("../src/app/repositories/layout.tsx", import.meta.url), "utf8");
  for (const layout of [dashboardLayout, repositoriesLayout]) {
    assert.match(layout, /createSupabaseServerClient\(\)/);
    assert.match(layout, /supabase\.auth\.getUser\(\)/);
    assert.match(layout, /resolveProtectedPageAuth\(/);
    assert.match(layout, /if \(auth\.redirectTo\) redirect\(auth\.redirectTo\)/);
    assert.match(layout, /dynamic = "force-dynamic"/);
  }
});
