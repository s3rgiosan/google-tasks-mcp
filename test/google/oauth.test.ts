import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GOOGLE_SCOPES,
  GoogleAuthError,
  buildAuthUrl,
  createAccessTokenProvider,
  exchangeCode,
  fetchUserInfo,
  refreshAccessToken,
} from "../../src/google/oauth.ts";

const creds = { clientId: "cid", clientSecret: "secret" };

test("scopes are openid, email and Google Tasks only", () => {
  assert.deepEqual(GOOGLE_SCOPES, ["openid", "email", "https://www.googleapis.com/auth/tasks"]);
});

test("buildAuthUrl asks for offline access with consent", () => {
  const url = new URL(buildAuthUrl({ clientId: "cid", redirectUri: "https://w.test/callback", state: "st" }));
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(url.searchParams.get("client_id"), "cid");
  assert.equal(url.searchParams.get("redirect_uri"), "https://w.test/callback");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("scope"), GOOGLE_SCOPES.join(" "));
  assert.equal(url.searchParams.get("state"), "st");
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("prompt"), "consent");
});

test("exchangeCode posts the code and refuses redirects, with a timeout", async (t) => {
  let seen: { url: string; init: RequestInit } | undefined;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    seen = { url: String(url), init };
    return Response.json({ access_token: "a", expires_in: 3600, refresh_token: "r" });
  });

  const token = await exchangeCode({ ...creds, code: "c", redirectUri: "https://w.test/callback" });
  assert.equal(token.refresh_token, "r");
  assert.equal(seen!.url, "https://oauth2.googleapis.com/token");
  const body = new URLSearchParams(String(seen!.init.body));
  assert.equal(body.get("grant_type"), "authorization_code");
  assert.equal(body.get("code"), "c");
  assert.equal(seen!.init.redirect, "manual");
  assert.ok(seen!.init.signal instanceof AbortSignal);
});

test("a token endpoint error keeps only Google's error code", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, { status: 400 }),
  );

  await assert.rejects(
    refreshAccessToken({ ...creds, refreshToken: "r" }),
    (e: GoogleAuthError) => e instanceof GoogleAuthError && e.code === "invalid_grant" && !e.message.includes("expired"),
  );
});

test("a non-JSON token response never reaches the error message", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("<html>secret</html>", { status: 200 }));

  await assert.rejects(
    refreshAccessToken({ ...creds, refreshToken: "r" }),
    (e: Error) => e instanceof GoogleAuthError && !e.message.includes("secret"),
  );
});

test("fetchUserInfo returns the email and whether Google verified it", async (t) => {
  let auth: string | undefined;
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    auth = (init.headers as Record<string, string>).Authorization;
    return Response.json({ email: "Me@Example.com", email_verified: true });
  });

  assert.deepEqual(await fetchUserInfo("tok"), { email: "Me@Example.com", verified: true });
  assert.equal(auth, "Bearer tok");
});

test("createAccessTokenProvider refreshes once and reuses the token", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json({ access_token: `a${calls}`, expires_in: 3600 });
  });
  const getToken = createAccessTokenProvider({ ...creds, refreshToken: "r" });

  assert.deepEqual(await Promise.all([getToken(), getToken()]), ["a1", "a1"]);
  assert.equal(await getToken(), "a1");
  assert.equal(calls, 1);
});

test("fetchUserInfo reports verified only for the boolean true", async (t) => {
  const cases: [string, Record<string, unknown>][] = [
    ["false", { email: "me@example.com", email_verified: false }],
    ["missing", { email: "me@example.com" }],
    ['the string "true"', { email: "me@example.com", email_verified: "true" }],
  ];
  for (const [name, body] of cases) {
    t.mock.method(globalThis, "fetch", async () => Response.json(body));
    assert.deepEqual(await fetchUserInfo("tok"), { email: "me@example.com", verified: false }, name);
    t.mock.restoreAll();
  }
});

test("fetchUserInfo rejects when Google answers with an error status", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ email: "me@example.com", email_verified: true }, { status: 500 }));

  await assert.rejects(fetchUserInfo("tok"), (e: GoogleAuthError) => e instanceof GoogleAuthError && e.code === "userinfo_failed");
});

test("refreshAccessToken posts the refresh grant with the client credentials", async (t) => {
  let seen: { url: string; init: RequestInit } | undefined;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    seen = { url: String(url), init };
    return Response.json({ access_token: "a", expires_in: 3600 });
  });

  await refreshAccessToken({ ...creds, refreshToken: "rtok" });
  assert.equal(seen!.url, "https://oauth2.googleapis.com/token");
  assert.equal(seen!.init.method, "POST");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(String(seen!.init.body))), {
    client_id: "cid",
    client_secret: "secret",
    refresh_token: "rtok",
    grant_type: "refresh_token",
  });
});

test("a token response without a usable access token is rejected", async (t) => {
  const bodies: unknown[] = [{ expires_in: 3600 }, { access_token: "a" }, { access_token: 5, expires_in: 3600 }, { access_token: "a", expires_in: "3600" }];
  for (const body of bodies) {
    t.mock.method(globalThis, "fetch", async () => Response.json(body));
    await assert.rejects(
      refreshAccessToken({ ...creds, refreshToken: "r" }),
      (e: GoogleAuthError) => e instanceof GoogleAuthError && e.code === "invalid_response",
      JSON.stringify(body),
    );
    t.mock.restoreAll();
  }
});

test("createAccessTokenProvider refreshes one minute before the token expires", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json({ access_token: `a${calls}`, expires_in: 3600 });
  });
  const getToken = createAccessTokenProvider({ ...creds, refreshToken: "r" });

  assert.equal(await getToken(), "a1");
  t.mock.timers.tick(3_539_000);
  assert.equal(await getToken(), "a1", "still valid 61 seconds before expiry");
  t.mock.timers.tick(1_000);
  assert.equal(await getToken(), "a2", "refreshed 60 seconds before expiry");
  assert.equal(calls, 2);
});

test("createAccessTokenProvider refreshes again after a token expires", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json({ access_token: `a${calls}`, expires_in: 3600 });
  });
  const getToken = createAccessTokenProvider({ ...creds, refreshToken: "r" });

  assert.equal(await getToken(), "a1");
  t.mock.timers.tick(3_600_000);
  assert.equal(await getToken(), "a2");
  t.mock.timers.tick(3_600_000);
  assert.equal(await getToken(), "a3");
});

test("createAccessTokenProvider tries again after a failed refresh", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return calls === 1 ? Response.json({ error: "temporarily_unavailable" }, { status: 503 }) : Response.json({ access_token: "a2", expires_in: 3600 });
  });
  const getToken = createAccessTokenProvider({ ...creds, refreshToken: "r" });

  await assert.rejects(getToken(), GoogleAuthError);
  assert.equal(await getToken(), "a2");
  assert.equal(calls, 2);
});
