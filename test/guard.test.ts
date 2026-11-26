import { test } from "node:test";
import assert from "node:assert/strict";
import { guard, type GuardEnv } from "../src/guard.ts";

const passed = (_forwarded?: Request) => Promise.resolve(new Response("passed"));

function env(allow = true, overrides: Partial<GuardEnv> = {}): GuardEnv & { keys: string[] } {
  const keys: string[] = [];
  return {
    keys,
    ALLOWED_ORIGINS: "https://claude.ai,https://claude.com",
    ALLOWED_REDIRECT_URIS: "https://claude.ai/api/mcp/auth_callback",
    ALLOW_DCR: "true",
    AUTH_RATE_LIMITER: {
      limit: async ({ key }: { key: string }) => {
        keys.push(key);
        return { success: allow };
      },
    },
    ...overrides,
  };
}

function register(body: string): Request {
  return new Request("https://worker.test/register", { method: "POST", headers: { "Content-Type": "application/json" }, body });
}

function req(path: string, headers: Record<string, string> = {}): Request {
  return new Request(`https://worker.test${path}`, { method: "POST", headers });
}

test("guard lets /mcp through with no Origin header", async () => {
  assert.equal(await (await guard(req("/mcp"), env(), passed)).text(), "passed");
});

test("guard lets /mcp through from claude.ai", async () => {
  assert.equal(await (await guard(req("/mcp", { Origin: "https://claude.ai" }), env(), passed)).text(), "passed");
});

test("guard refuses /mcp from another origin with 403", async () => {
  for (const origin of ["https://evil.example", "https://sub.claude.ai", "https://claude.ai:8443", "null"]) {
    assert.equal((await guard(req("/mcp", { Origin: origin }), env(), passed)).status, 403, origin);
  }
});

test("guard answers 404 for paths that only start with /mcp", async () => {
  for (const path of ["/mcp/", "/mcpx", "/mcp/extra"]) {
    assert.equal((await guard(req(path, { Origin: "https://evil.example" }), env(), passed)).status, 404, path);
  }
});

test("guard rate limits /authorize, /token and /register per client IP and path", async () => {
  for (const path of ["/authorize", "/token", "/register"]) {
    const e = env(false);
    const res = await guard(req(path, { "CF-Connecting-IP": "203.0.113.7" }), e, passed);
    assert.equal(res.status, 429, path);
    assert.equal(res.headers.get("Retry-After"), "60");
    assert.deepEqual(e.keys, [`203.0.113.7 ${path}`]);
  }
});

test("guard lets a rate-limited path through while under the limit", async () => {
  assert.equal(await (await guard(req("/token"), env(true), passed)).text(), "passed");
});

test("guard does not rate limit /mcp or /callback", async () => {
  for (const path of ["/mcp", "/callback"]) {
    const e = env(false);
    assert.equal(await (await guard(req(path), e, passed)).text(), "passed", path);
    assert.deepEqual(e.keys, []);
  }
});

test("guard lets a registration through when every redirect URI is allowed", async () => {
  const body = JSON.stringify({ client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] });
  const res = await guard(register(body), env(), async (forwarded) => new Response(await forwarded.text()));
  assert.equal(await res.text(), body, "the library still gets the whole body");
});

test("guard refuses a registration with any redirect URI that isn't allowed", async () => {
  for (const uris of [["https://evil.example/cb"], ["https://claude.ai/api/mcp/auth_callback", "https://evil.example/cb"], []]) {
    const res = await guard(register(JSON.stringify({ redirect_uris: uris })), env(), passed);
    assert.equal(res.status, 400, JSON.stringify(uris));
    assert.equal(((await res.json()) as { error: string }).error, "invalid_redirect_uri");
  }
});

test("guard refuses a registration that isn't JSON", async () => {
  const res = await guard(register("not json"), env(), passed);
  assert.equal(res.status, 400);
});

test("guard answers 404 on /register when ALLOW_DCR is false", async () => {
  const res = await guard(register(JSON.stringify({ redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] })), env(true, { ALLOW_DCR: "false" }), passed);
  assert.equal(res.status, 404);
});
