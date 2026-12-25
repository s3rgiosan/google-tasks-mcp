/**
 * Security checks against a running Worker: `npm run dev`, or the Worker at BASE_URL. The suite
 * registers clients, so that Worker needs ALLOW_DCR "true" (locally, in .dev.vars).
 *
 * The OAuth endpoints allow 10 requests a minute per IP, and one run makes 5 requests to
 * /authorize before the last test. That last test sends more until /authorize answers 429, and
 * the /token test before it does the same for /token, so every run ends rate limited. Wait a
 * minute between runs. A rate-limited run fails; it never passes.
 * Not covered, because they need a real Google sign-in: refusing another Google account, and
 * checking the Worker logs for secrets or task text.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

const BASE = process.env.BASE_URL ?? "http://localhost:8788";
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

function notRateLimited(res: Response): void {
  assert.notEqual(res.status, 429, "rate limited: wait a minute and run again");
}

async function register(redirectUri: string): Promise<string> {
  const res = await fetch(`${BASE}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    // A confidential client: the library alone doesn't require PKCE from these.
    body: JSON.stringify({ client_name: "security test", redirect_uris: [redirectUri], token_endpoint_auth_method: "client_secret_basic" }),
  });
  notRateLimited(res);
  assert.equal(res.status, 201, `register: ${await res.clone().text()}`);
  return ((await res.json()) as { client_id: string }).client_id;
}

function authorizeUrl(clientId: string, params: Record<string, string>): string {
  const url = new URL(`${BASE}/authorize`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", CLAUDE_CALLBACK);
  url.searchParams.set("scope", "tasks");
  url.searchParams.set("state", "s");
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

function s256(): Record<string, string> {
  const verifier = randomBytes(32).toString("base64url");
  return { code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" };
}

async function authorize(url: string): Promise<Response> {
  const res = await fetch(url, { redirect: "manual" });
  notRateLimited(res);
  return res;
}

test("/mcp without a token returns 401", async () => {
  assert.equal((await fetch(`${BASE}/mcp`, { method: "POST" })).status, 401);
});

test("/mcp from a disallowed Origin returns 403", async () => {
  const res = await fetch(`${BASE}/mcp`, { method: "POST", headers: { Origin: "https://evil.example" } });
  assert.equal(res.status, 403);
});

test("paths that only start with /mcp return 404", async () => {
  for (const path of ["/mcp/", "/mcpx"]) {
    const res = await fetch(`${BASE}${path}`, { method: "POST", headers: { Origin: "https://evil.example" } });
    assert.equal(res.status, 404, path);
  }
});

test("authorization requests", async (t) => {
  const clientId = await register(CLAUDE_CALLBACK);

  await t.test("a valid request with PKCE S256 shows the consent page and sets the flow cookie", async () => {
    const res = await authorize(authorizeUrl(clientId, s256()));
    assert.equal(res.status, 200);
    assert.match(await res.text(), /Connect Google Tasks\?/);
    assert.match(res.headers.get("Set-Cookie") ?? "", /^__Host-gtasks_auth=.+; Secure; HttpOnly; SameSite=Lax/);
  });

  await t.test("a request without PKCE is refused", async () => {
    const res = await authorize(authorizeUrl(clientId, {}));
    assert.equal(res.status, 400);
    assert.match(await res.text(), /PKCE is required/);
  });

  await t.test("a request with code_challenge_method=plain goes back with invalid_request", async () => {
    const res = await authorize(authorizeUrl(clientId, { code_challenge: "x".repeat(43), code_challenge_method: "plain" }));
    assert.equal(res.status, 302);
    assert.equal(new URL(res.headers.get("Location")!).searchParams.get("error"), "invalid_request");
  });

  // The library's exact-match rule on the client's registered redirect URIs refuses this request
  // before the Worker's own allowlist check runs. Unit tests cover the Worker's allowlist.
  await t.test("the library's exact-match rule refuses an unregistered redirect_uri without a redirect", async () => {
    const res = await authorize(authorizeUrl(clientId, { ...s256(), redirect_uri: "https://claude.ai/other" }));
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("Location"), null);
  });

  await t.test("a consent decision without the flow cookie is refused", async () => {
    const res = await fetch(`${BASE}/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ nonce: "forged", decision: "approve" }),
      redirect: "manual",
    });
    notRateLimited(res);
    assert.equal(res.status, 400);
    assert.match(await res.text(), /Session expired/);
  });
});

test("a registration with a redirect URI outside the allowlist is refused before it is stored", async () => {
  const res = await fetch(`${BASE}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Claude", redirect_uris: ["https://evil.example/callback"] }),
  });
  notRateLimited(res);
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as { error: string }).error, "invalid_redirect_uri");
});

test("the authorization server metadata allows only the S256 code challenge method", async () => {
  const res = await fetch(`${BASE}/.well-known/oauth-authorization-server`);
  assert.equal(res.status, 200);
  const metadata = (await res.json()) as { code_challenge_methods_supported?: unknown };
  assert.deepEqual(metadata.code_challenge_methods_supported, ["S256"]);
});

test("a callback without the flow cookie is refused", async () => {
  const res = await fetch(`${BASE}/callback?code=x&state=y`, { redirect: "manual" });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /Session expired/);
});

test("/token is rate limited", async () => {
  const statuses: number[] = [];
  for (let i = 0; i < 15; i++) statuses.push((await fetch(`${BASE}/token`, { method: "POST" })).status);
  assert.ok(statuses.includes(429), `statuses: ${statuses.join(",")}`);
});

// Keep this test last: it leaves /authorize rate limited for a minute.
test("/authorize is rate limited", async () => {
  const statuses: number[] = [];
  for (let i = 0; i < 15; i++) statuses.push((await fetch(`${BASE}/authorize`, { redirect: "manual" })).status);
  assert.ok(statuses.includes(429), `statuses: ${statuses.join(",")}`);
});
