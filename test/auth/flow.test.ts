import { test } from "node:test";
import assert from "node:assert/strict";
import type { AuthRequest } from "@cloudflare/workers-oauth-provider";
import { AUTH_COOKIE, createAuthHandler, type AuthEnv, type GoogleSignIn } from "../../src/auth/flow.ts";
import { readCookie } from "../../src/lib/cookies.ts";

const BASE = "https://worker.test";
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

function authRequest(overrides: Partial<AuthRequest> = {}): AuthRequest {
  return {
    responseType: "code",
    clientId: "client-1",
    redirectUri: CLAUDE_CALLBACK,
    scope: ["tasks"],
    state: "client-state",
    codeChallenge: "challenge",
    codeChallengeMethod: "S256",
    ...overrides,
  };
}

/** Thrown the way the library throws, recognized by name. */
class FakeAuthorizationError extends Error {
  override name = "AuthorizationError";
  constructor(
    readonly code: string,
    readonly description: string,
    readonly redirectUri?: string,
    readonly state?: string,
    readonly issuer?: string,
  ) {
    super(description);
  }
}

interface Fixture {
  env: AuthEnv;
  completed: unknown[];
  revoked: string[];
  /** Calls in order: "complete" and "revoke:<id>". */
  calls: string[];
}

function fixture(
  options: { parse?: () => Promise<AuthRequest>; grants?: { id: string }[][]; lookup?: () => Promise<never>; completeFails?: boolean; revokeFails?: string } = {},
): Fixture {
  const completed: unknown[] = [];
  const revoked: string[] = [];
  const calls: string[] = [];
  const env: AuthEnv = {
    GOOGLE_CLIENT_ID: "gid",
    GOOGLE_CLIENT_SECRET: "gsecret",
    ALLOWED_EMAIL: "me@example.com",
    ALLOWED_REDIRECT_URIS: `${CLAUDE_CALLBACK},https://claude.com/api/mcp/auth_callback`,
    SESSION_SECRET: "test-secret-with-enough-entropy-0123456789",
    OAUTH_PROVIDER: {
      parseAuthRequest: options.parse ?? (async () => authRequest()),
      lookupClient:
        options.lookup ??
        (async (clientId: string) =>
          clientId === "client-1" ? ({ clientId, clientName: "Claude", redirectUris: [CLAUDE_CALLBACK] } as never) : null),
      completeAuthorization: async (opts: unknown) => {
        if (options.completeFails) throw new Error("KV write failed");
        calls.push("complete");
        completed.push(opts);
        return { redirectTo: `${CLAUDE_CALLBACK}?code=issued&state=client-state` };
      },
      // Pages of grants; the cursor is the next page's index.
      listUserGrants: async (userId: string, listOptions?: { cursor?: string }) => {
        assert.equal(userId, "owner");
        const pages = options.grants ?? [[]];
        const index = Number(listOptions?.cursor ?? "0");
        const next = index + 1 < pages.length ? String(index + 1) : undefined;
        return { items: (pages[index] ?? []) as never[], ...(next ? { cursor: next } : {}) };
      },
      revokeGrant: async (grantId: string, userId: string) => {
        assert.equal(userId, "owner");
        if (options.revokeFails === grantId) throw new Error("KV delete failed");
        calls.push(`revoke:${grantId}`);
        revoked.push(grantId);
      },
    },
  };
  return { env, completed, revoked, calls };
}

function google(overrides: Partial<GoogleSignIn> = {}): GoogleSignIn {
  return {
    exchangeCode: async () => ({ access_token: "ga", expires_in: 3600, refresh_token: "grefresh" }),
    fetchUserInfo: async () => ({ email: "Me@Example.com", verified: true }),
    ...overrides,
  };
}

function cookieFrom(res: Response): string {
  const value = readCookie(res.headers.get("Set-Cookie"), AUTH_COOKIE);
  assert.ok(value, "expected the auth cookie");
  return value;
}

/** Walk GET /authorize and return the consent page's nonce and cookie. */
async function startConsent(handler: ReturnType<typeof createAuthHandler>, env: AuthEnv) {
  const res = await handler.fetch(new Request(`${BASE}/authorize?client_id=client-1`), env);
  assert.equal(res.status, 200);
  const nonce = /name="nonce" value="([^"]+)"/.exec(await res.text())![1]!;
  return { nonce, cookie: cookieFrom(res) };
}

function decide(cookie: string | null, nonce: string, decision: string): Request {
  return new Request(`${BASE}/authorize`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...(cookie ? { Cookie: `${AUTH_COOKIE}=${cookie}` } : {}) },
    body: new URLSearchParams({ nonce, decision }),
  });
}

/** Walk consent and approval, and return the Google state and cookie for /callback. */
async function startGoogle(handler: ReturnType<typeof createAuthHandler>, env: AuthEnv) {
  const { nonce, cookie } = await startConsent(handler, env);
  const res = await handler.fetch(decide(cookie, nonce, "approve"), env);
  assert.equal(res.status, 302);
  const location = new URL(res.headers.get("Location")!);
  return { state: location.searchParams.get("state")!, cookie: cookieFrom(res), location };
}

function callback(cookie: string | null, query: string): Request {
  return new Request(`${BASE}/callback?${query}`, { headers: cookie ? { Cookie: `${AUTH_COOKIE}=${cookie}` } : {} });
}

test("GET /authorize shows a consent page naming the client and sets the sealed cookie", async () => {
  const { env } = fixture();
  const res = await createAuthHandler(() => google()).fetch(new Request(`${BASE}/authorize`), env);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Connect Google Tasks\?/);
  assert.match(html, /<strong>Claude<\/strong>/);
  assert.match(html, /<code>client-1<\/code>/, "the raw client ID is shown");
  assert.match(html, /<code>https:\/\/claude\.ai\/api\/mcp\/auth_callback<\/code>/, "the full redirect URI is shown");
  assert.match(res.headers.get("Set-Cookie")!, /^__Host-gtasks_auth=[^;]+; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=600$/);
});

test("GET /authorize refuses a request without PKCE", async () => {
  const { env } = fixture({ parse: async () => authRequest({ codeChallenge: undefined, codeChallengeMethod: undefined }) });
  const res = await createAuthHandler(() => google()).fetch(new Request(`${BASE}/authorize`), env);
  assert.equal(res.status, 400);
  assert.match(await res.text(), /PKCE is required/);
});

test("GET /authorize refuses a redirect outside the allowed hosts", async () => {
  const { env } = fixture({ parse: async () => authRequest({ redirectUri: "https://claude.ai/some/other/path" }) });
  const res = await createAuthHandler(() => google()).fetch(new Request(`${BASE}/authorize`), env);
  assert.equal(res.status, 400);
  assert.match(await res.text(), /Redirect not allowed/);
});

test("GET /authorize sends a library error back to an allowed redirect", async () => {
  const { env } = fixture({
    parse: async () => {
      throw new FakeAuthorizationError("invalid_request", "plain not allowed", CLAUDE_CALLBACK, "client-state");
    },
  });
  const res = await createAuthHandler(() => google()).fetch(new Request(`${BASE}/authorize`), env);
  assert.equal(res.status, 302);
  const location = new URL(res.headers.get("Location")!);
  assert.equal(location.searchParams.get("error"), "invalid_request");
  assert.equal(location.searchParams.get("state"), "client-state");
});

test("GET /authorize renders a library error locally when its redirect isn't allowed", async () => {
  const { env } = fixture({
    parse: async () => {
      throw new FakeAuthorizationError("invalid_request", "bad <b>", "https://evil.example/cb");
    },
  });
  const res = await createAuthHandler(() => google()).fetch(new Request(`${BASE}/authorize`), env);
  assert.equal(res.status, 400);
  const html = await res.text();
  assert.match(html, /bad &lt;b&gt;/);
});

test("GET /authorize renders a page for any other parse failure", async () => {
  const { env } = fixture({
    parse: async () => {
      throw new Error("CIMD fetch failed: secret detail");
    },
  });
  const res = await createAuthHandler(() => google()).fetch(new Request(`${BASE}/authorize`), env);
  assert.equal(res.status, 400);
  assert.doesNotMatch(await res.text(), /secret detail/);
});

test("POST /authorize with deny returns access_denied to the client", async () => {
  const { env } = fixture();
  const handler = createAuthHandler(() => google());
  const { nonce, cookie } = await startConsent(handler, env);

  const res = await handler.fetch(decide(cookie, nonce, "deny"), env);
  assert.equal(res.status, 302);
  const location = new URL(res.headers.get("Location")!);
  assert.equal(location.origin + location.pathname, CLAUDE_CALLBACK);
  assert.equal(location.searchParams.get("error"), "access_denied");
  assert.match(res.headers.get("Set-Cookie")!, /Max-Age=0/);
});

test("POST /authorize with approve sends the browser to Google with a fresh state", async () => {
  const { env } = fixture();
  const handler = createAuthHandler(() => google());
  const { nonce } = await startConsent(handler, env);
  const { state, location } = await startGoogle(handler, env);

  assert.equal(location.hostname, "accounts.google.com");
  assert.equal(location.searchParams.get("redirect_uri"), `${BASE}/callback`);
  assert.ok(state.length >= 32);
  assert.notEqual(state, nonce);
});

test("POST /authorize refuses a missing cookie or a wrong nonce", async () => {
  const { env } = fixture();
  const handler = createAuthHandler(() => google());
  const { nonce, cookie } = await startConsent(handler, env);

  assert.equal((await handler.fetch(decide(null, nonce, "approve"), env)).status, 400);
  assert.equal((await handler.fetch(decide(cookie, "wrong", "approve"), env)).status, 400);
});

test("POST /authorize refuses a cookie from the Google step", async () => {
  const { env } = fixture();
  const handler = createAuthHandler(() => google());
  const { state, cookie } = await startGoogle(handler, env);

  assert.equal((await handler.fetch(decide(cookie, state, "approve"), env)).status, 400);
});

test("GET /callback completes the authorization for the allowed account", async () => {
  const { env, completed, revoked, calls } = fixture({ grants: [[{ id: "old-1" }], [{ id: "old-2" }]] });
  const handler = createAuthHandler(() => google());
  const { state, cookie } = await startGoogle(handler, env);

  const res = await handler.fetch(callback(cookie, `code=gcode&state=${state}`), env);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("Location"), `${CLAUDE_CALLBACK}?code=issued&state=client-state`);
  assert.match(res.headers.get("Set-Cookie")!, /Max-Age=0/);
  assert.deepEqual(revoked, ["old-1", "old-2"], "every page of earlier grants is revoked");
  assert.deepEqual(calls, ["complete", "revoke:old-1", "revoke:old-2"], "the new grant exists before the old ones go");
  const options = completed[0] as { userId: string; scope: string[]; props: unknown };
  // An opaque user ID: the library puts it in plaintext in codes, tokens and KV keys.
  assert.equal(options.userId, "owner");
  assert.deepEqual(options.scope, ["tasks"]);
  assert.deepEqual(options.props, { email: "me@example.com", googleRefreshToken: "grefresh" });
});

test("GET /callback refuses a state that doesn't match the cookie", async () => {
  const { env, completed } = fixture();
  const handler = createAuthHandler(() => google());
  const { cookie } = await startGoogle(handler, env);

  const res = await handler.fetch(callback(cookie, "code=gcode&state=forged"), env);
  assert.equal(res.status, 400);
  assert.equal(completed.length, 0);
});

test("GET /callback refuses another Google account and keeps the owner's grants", async () => {
  const { env, completed, revoked } = fixture({ grants: [[{ id: "owner-grant" }]] });
  const handler = createAuthHandler(() => google({ fetchUserInfo: async () => ({ email: "other@example.com", verified: true }) }));
  const { state, cookie } = await startGoogle(handler, env);

  const res = await handler.fetch(callback(cookie, `code=gcode&state=${state}`), env);
  assert.equal(res.status, 403);
  assert.equal(completed.length, 0);
  assert.deepEqual(revoked, []);
});

test("GET /callback refuses an unverified email and keeps the owner's grants", async () => {
  const { env, completed, revoked } = fixture({ grants: [[{ id: "owner-grant" }]] });
  const handler = createAuthHandler(() => google({ fetchUserInfo: async () => ({ email: "me@example.com", verified: false }) }));
  const { state, cookie } = await startGoogle(handler, env);

  assert.equal((await handler.fetch(callback(cookie, `code=gcode&state=${state}`), env)).status, 403);
  assert.equal(completed.length, 0);
  assert.deepEqual(revoked, []);
});

test("GET /callback passes a Google error back to the client as access_denied", async () => {
  const { env } = fixture();
  const handler = createAuthHandler(() => google());
  const { state, cookie } = await startGoogle(handler, env);

  const res = await handler.fetch(callback(cookie, `error=access_denied&state=${state}`), env);
  assert.equal(res.status, 302);
  assert.equal(new URL(res.headers.get("Location")!).searchParams.get("error"), "access_denied");
});

test("GET /callback turns a Google failure into server_error for the client", async (t) => {
  t.mock.method(console, "error", () => {});
  const { env } = fixture();
  const handler = createAuthHandler(() =>
    google({
      exchangeCode: async () => {
        throw new Error("timeout talking to Google");
      },
    }),
  );
  const { state, cookie } = await startGoogle(handler, env);

  const res = await handler.fetch(callback(cookie, `code=gcode&state=${state}`), env);
  assert.equal(res.status, 302);
  const location = new URL(res.headers.get("Location")!);
  assert.equal(location.searchParams.get("error"), "server_error");
  assert.equal(location.searchParams.get("state"), "client-state");
});

test("GET /callback refuses a sign-in without the Tasks permission and keeps the owner's grants", async () => {
  const { env, completed, revoked } = fixture({ grants: [[{ id: "owner-grant" }]] });
  const token = { access_token: "ga", expires_in: 3600, refresh_token: "grefresh", scope: "openid https://www.googleapis.com/auth/userinfo.email" };
  const handler = createAuthHandler(() => google({ exchangeCode: async () => token }));
  const { state, cookie } = await startGoogle(handler, env);

  const res = await handler.fetch(callback(cookie, `code=gcode&state=${state}`), env);
  assert.equal(res.status, 400);
  assert.match(await res.text(), /tick the Google Tasks permission/);
  assert.match(res.headers.get("Set-Cookie")!, /Max-Age=0/);
  assert.equal(completed.length, 0);
  assert.deepEqual(revoked, []);
});

test("GET /callback accepts a sign-in whose scopes include Tasks", async () => {
  const { env, completed } = fixture();
  const token = { access_token: "ga", expires_in: 3600, refresh_token: "grefresh", scope: "openid https://www.googleapis.com/auth/tasks" };
  const handler = createAuthHandler(() => google({ exchangeCode: async () => token }));
  const { state, cookie } = await startGoogle(handler, env);

  assert.equal((await handler.fetch(callback(cookie, `code=gcode&state=${state}`), env)).status, 302);
  assert.equal(completed.length, 1);
});

test("GET /callback finishes the sign-in when an earlier grant can't be revoked", async (t) => {
  t.mock.method(console, "error", () => {});
  const { env, revoked } = fixture({ grants: [[{ id: "old-1" }, { id: "old-2" }]], revokeFails: "old-1" });
  const handler = createAuthHandler(() => google());
  const { state, cookie } = await startGoogle(handler, env);

  const res = await handler.fetch(callback(cookie, `code=gcode&state=${state}`), env);
  assert.equal(res.headers.get("Location"), `${CLAUDE_CALLBACK}?code=issued&state=client-state`);
  assert.deepEqual(revoked, ["old-2"], "the other grants are still revoked");
});

test("an error sent to the client names the issuer", async () => {
  const { env } = fixture({ parse: async () => authRequest({ issuer: BASE }) });
  const handler = createAuthHandler(() => google());
  const { nonce, cookie } = await startConsent(handler, env);

  const res = await handler.fetch(decide(cookie, nonce, "deny"), env);
  assert.equal(new URL(res.headers.get("Location")!).searchParams.get("iss"), BASE);
});

test("GET /callback without a refresh token asks to remove the app at Google", async () => {
  const { env, completed } = fixture();
  const handler = createAuthHandler(() => google({ exchangeCode: async () => ({ access_token: "ga", expires_in: 3600 }) }));
  const { state, cookie } = await startGoogle(handler, env);

  const res = await handler.fetch(callback(cookie, `code=gcode&state=${state}`), env);
  assert.equal(res.status, 400);
  assert.match(await res.text(), /myaccount\.google\.com\/permissions/);
  assert.equal(completed.length, 0);
});

test("unknown paths return 404 and /health returns ok", async () => {
  const { env } = fixture();
  const handler = createAuthHandler(() => google());
  assert.equal((await handler.fetch(new Request(`${BASE}/nope`), env)).status, 404);
  assert.equal(await (await handler.fetch(new Request(`${BASE}/health`), env)).text(), "ok");
});

test("GET /authorize renders a page when the client lookup fails", async (t) => {
  t.mock.method(console, "error", () => {});
  const { env } = fixture({
    lookup: async () => {
      throw new Error("CIMD fetch failed: secret detail");
    },
  });
  const res = await createAuthHandler(() => google()).fetch(new Request(`${BASE}/authorize`), env);
  assert.equal(res.status, 400);
  assert.doesNotMatch(await res.text(), /secret detail/);
});

test("POST /authorize with a body that isn't a form is refused", async () => {
  const { env } = fixture();
  const res = await createAuthHandler(() => google()).fetch(
    new Request(`${BASE}/authorize`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }),
    env,
  );
  assert.equal(res.status, 400);
  assert.match(await res.text(), /Session expired/);
});

test("a SESSION_SECRET that is too short gives a setup error page, not a crash", async (t) => {
  t.mock.method(console, "error", () => {});
  const { env } = fixture();
  env.SESSION_SECRET = "short";
  const res = await createAuthHandler(() => google()).fetch(new Request(`${BASE}/authorize`), env);
  assert.equal(res.status, 500);
  const html = await res.text();
  assert.match(html, /Something went wrong/);
  assert.doesNotMatch(html, /SESSION_SECRET/);
});

test("GET /callback keeps the earlier grants when the new grant can't be created", async (t) => {
  t.mock.method(console, "error", () => {});
  const { env, revoked } = fixture({ grants: [[{ id: "old-1" }]], completeFails: true });
  const handler = createAuthHandler(() => google());
  const { state, cookie } = await startGoogle(handler, env);

  const res = await handler.fetch(callback(cookie, `code=gcode&state=${state}`), env);
  assert.equal(new URL(res.headers.get("Location")!).searchParams.get("error"), "server_error");
  assert.deepEqual(revoked, []);
});

const XSS = "<img src=x onerror=alert(1)>";

test("POST /authorize with approve sets the flow cookie for 600 seconds with a value", async () => {
  const { env } = fixture();
  const handler = createAuthHandler(() => google());
  const { nonce, cookie } = await startConsent(handler, env);

  const res = await handler.fetch(decide(cookie, nonce, "approve"), env);
  assert.match(res.headers.get("Set-Cookie")!, /^__Host-gtasks_auth=[^;]+; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=600$/);
});

test("the consent page escapes the client name", async () => {
  const { env } = fixture({ lookup: async () => ({ clientId: "client-1", clientName: XSS, redirectUris: [CLAUDE_CALLBACK] }) as never });
  const res = await createAuthHandler(() => google()).fetch(new Request(`${BASE}/authorize`), env);
  const html = await res.text();
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img/);
});

test("the consent page escapes the client ID", async () => {
  const { env } = fixture({
    parse: async () => authRequest({ clientId: XSS }),
    lookup: async () => ({ clientId: XSS, clientName: "Claude", redirectUris: [CLAUDE_CALLBACK] }) as never,
  });
  const res = await createAuthHandler(() => google()).fetch(new Request(`${BASE}/authorize`), env);
  const html = await res.text();
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img/);
});

test("the Not allowed page escapes the email", async () => {
  const { env } = fixture();
  const handler = createAuthHandler(() => google({ fetchUserInfo: async () => ({ email: XSS, verified: true }) }));
  const { state, cookie } = await startGoogle(handler, env);

  const res = await handler.fetch(callback(cookie, `code=gcode&state=${state}`), env);
  assert.equal(res.status, 403);
  const html = await res.text();
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img/);
});

test("GET /callback grants only the tasks scope when the request also asks for others", async () => {
  const { env, completed } = fixture({ parse: async () => authRequest({ scope: ["tasks", "admin"] }) });
  const handler = createAuthHandler(() => google());
  const { state, cookie } = await startGoogle(handler, env);

  await handler.fetch(callback(cookie, `code=gcode&state=${state}`), env);
  assert.deepEqual((completed[0] as { scope: string[] }).scope, ["tasks"]);
});

test("GET /callback refuses every account when ALLOWED_EMAIL is empty", async () => {
  const { env, completed } = fixture();
  env.ALLOWED_EMAIL = "";
  const handler = createAuthHandler(() => google({ fetchUserInfo: async () => ({ email: " ", verified: true }) }));
  const { state, cookie } = await startGoogle(handler, env);

  const res = await handler.fetch(callback(cookie, `code=gcode&state=${state}`), env);
  assert.equal(res.status, 403);
  assert.equal(completed.length, 0);
});

test("the Session expired page clears the flow cookie", async () => {
  const { env } = fixture();
  const res = await createAuthHandler(() => google()).fetch(decide(null, "forged", "approve"), env);
  assert.equal(res.status, 400);
  assert.match(await res.text(), /Session expired/);
  assert.match(res.headers.get("Set-Cookie")!, /Max-Age=0/);
});

test("GET /authorize never shows the message of an error that is not from the library", async (t) => {
  t.mock.method(console, "error", () => {});
  const message = "internal detail 4711";
  const { env } = fixture({
    parse: async () => {
      throw Object.assign(new Error(message), { code: "invalid_request", description: message, redirectUri: CLAUDE_CALLBACK });
    },
  });
  const res = await createAuthHandler(() => google()).fetch(new Request(`${BASE}/authorize`), env);
  assert.equal(res.status, 400);
  assert.equal(res.headers.get("Location"), null);
  assert.doesNotMatch(await res.text(), /internal detail/);
});

test("GET /authorize passes the issuer of a library error back in iss", async () => {
  const { env } = fixture({
    parse: async () => {
      throw new FakeAuthorizationError("invalid_request", "plain not allowed", CLAUDE_CALLBACK, "client-state", "https://worker.test");
    },
  });
  const res = await createAuthHandler(() => google()).fetch(new Request(`${BASE}/authorize`), env);
  assert.equal(res.status, 302);
  assert.equal(new URL(res.headers.get("Location")!).searchParams.get("iss"), "https://worker.test");
});

test("POST /authorize refuses a nonce that is a file with 400, not a crash", async () => {
  const { env } = fixture();
  const handler = createAuthHandler(() => google());
  const { cookie } = await startConsent(handler, env);
  const form = new FormData();
  form.set("nonce", new File(["x"], "nonce.txt"));
  form.set("decision", "approve");

  const res = await handler.fetch(new Request(`${BASE}/authorize`, { method: "POST", headers: { Cookie: `${AUTH_COOKIE}=${cookie}` }, body: form }), env);
  assert.equal(res.status, 400);
  assert.match(await res.text(), /Session expired/);
});

test("GET /callback without a code returns 400 and completes nothing", async () => {
  const { env, completed } = fixture();
  let exchanged = 0;
  const handler = createAuthHandler(() =>
    google({
      exchangeCode: async () => {
        exchanged++;
        return { access_token: "ga", expires_in: 3600, refresh_token: "grefresh" };
      },
    }),
  );
  const { state, cookie } = await startGoogle(handler, env);

  const res = await handler.fetch(callback(cookie, `state=${state}`), env);
  assert.equal(res.status, 400);
  assert.match(await res.text(), /did not return an authorization code/);
  assert.equal(exchanged, 0);
  assert.equal(completed.length, 0);
});

test("GET /callback stores the client name in the grant metadata", async () => {
  const { env, completed } = fixture();
  const handler = createAuthHandler(() => google());
  const { state, cookie } = await startGoogle(handler, env);

  await handler.fetch(callback(cookie, `code=gcode&state=${state}`), env);
  assert.deepEqual((completed[0] as { metadata: unknown }).metadata, { clientName: "Claude" });
});

test("GET /authorize refuses a client the library does not know", async () => {
  const { env } = fixture({ parse: async () => authRequest({ clientId: "unregistered" }) });
  const res = await createAuthHandler(() => google()).fetch(new Request(`${BASE}/authorize`), env);
  assert.equal(res.status, 400);
  assert.match(await res.text(), /Unknown client/);
});

test("GET / names the /mcp connector URL", async () => {
  const { env } = fixture();
  const res = await createAuthHandler(() => google()).fetch(new Request(`${BASE}/`), env);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /https:\/\/worker\.test\/mcp/);
});
