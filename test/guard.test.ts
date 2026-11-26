import { test } from "node:test";
import assert from "node:assert/strict";
import { guard, type GuardEnv } from "../src/guard.ts";

const passed = () => Promise.resolve(new Response("passed"));

function env(allow = true): GuardEnv & { keys: string[] } {
  const keys: string[] = [];
  return {
    keys,
    ALLOWED_ORIGINS: "https://claude.ai,https://claude.com",
    AUTH_RATE_LIMITER: {
      limit: async ({ key }: { key: string }) => {
        keys.push(key);
        return { success: allow };
      },
    },
  };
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
