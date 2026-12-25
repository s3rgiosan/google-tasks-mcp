import { test } from "node:test";
import assert from "node:assert/strict";
import { guard, isDcrEnabled, rateLimitClient, type GuardDeps, type GuardEnv } from "../src/guard.ts";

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

function register(body: string, headers: Record<string, string> = {}): Request {
  return new Request("https://worker.test/register", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body });
}

const VALID_REGISTRATION = JSON.stringify({ client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] });

/** A registration budget that records how often it was asked. */
function budget(allow = true): GuardDeps & { taken: number } {
  const deps = {
    taken: 0,
    takeRegistration: async () => {
      deps.taken++;
      return allow;
    },
  };
  return deps;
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

test("guard rate limits /authorize, /callback, /token and /register per client IP and path", async () => {
  for (const path of ["/authorize", "/callback", "/token", "/register"]) {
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

test("guard does not rate limit /mcp", async () => {
  const e = env(false);
  assert.equal(await (await guard(req("/mcp"), e, passed)).text(), "passed");
  assert.deepEqual(e.keys, []);
});

test("guard counts an IPv6 client by its /64 network", async () => {
  const e = env();
  for (const ip of ["2001:db8:1:2::1", "2001:db8:1:2:ffff:0:0:9"]) await guard(req("/token", { "CF-Connecting-IP": ip }), e, passed);
  assert.deepEqual(e.keys, ["2001:db8:1:2::/64 /token", "2001:db8:1:2::/64 /token"]);
});

test("rateLimitClient keeps IPv4 and normalizes IPv6 networks", () => {
  const cases: [string, string][] = [
    ["203.0.113.7", "203.0.113.7"],
    ["unknown", "unknown"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["2001:0DB8:0000:0000:0000:0000:0000:0001", "2001:db8:0:0::/64"],
    ["2001:db8:0:1::", "2001:db8:0:1::/64"],
    ["::1", "0:0:0:0::/64"],
    ["::ffff:203.0.113.7", "::ffff:203.0.113.7"],
  ];
  for (const [ip, expected] of cases) assert.equal(rateLimitClient(ip), expected, ip);
});

test("guard lets a registration through when every redirect URI is allowed", async () => {
  const body = JSON.stringify({ client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] });
  const deps = budget();
  const res = await guard(register(body), env(), async (forwarded) => new Response(await forwarded.text()), deps);
  assert.equal(await res.text(), body, "the library still gets the whole body");
  assert.equal(deps.taken, 1);
});

test("guard refuses a registration with any redirect URI that isn't allowed", async () => {
  for (const uris of [["https://evil.example/cb"], ["https://claude.ai/api/mcp/auth_callback", "https://evil.example/cb"], []]) {
    const deps = budget();
    const res = await guard(register(JSON.stringify({ redirect_uris: uris })), env(), passed, deps);
    assert.equal(res.status, 400, JSON.stringify(uris));
    assert.equal(deps.taken, 0, "a refused registration uses no budget");
    assert.equal(((await res.json()) as { error: string }).error, "invalid_redirect_uri");
  }
});

test("guard refuses a registration that isn't JSON", async () => {
  const res = await guard(register("not json"), env(), passed, budget());
  assert.equal(res.status, 400);
});

test("guard answers 404 on /register when ALLOW_DCR is false", async () => {
  const res = await guard(register(VALID_REGISTRATION), env(true, { ALLOW_DCR: "false" }), passed, budget());
  assert.equal(res.status, 404);
});

test("guard refuses a registration once the daily budget is used up", async () => {
  const res = await guard(register(VALID_REGISTRATION), env(), passed, budget(false));
  assert.equal(res.status, 429);
  assert.equal(((await res.json()) as { error: string }).error, "temporarily_unavailable");
});

test("guard refuses a registration body over 1 MiB", async () => {
  const big = JSON.stringify({ redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], pad: "x".repeat(1024 * 1024) });
  const deps = budget();
  assert.equal((await guard(register(big), env(), passed, deps)).status, 413, "by length");
  assert.equal((await guard(register(VALID_REGISTRATION, { "Content-Length": String(2 * 1024 * 1024) }), env(), passed, deps)).status, 413, "by header");
  assert.equal(deps.taken, 0);
});

test("guard checks registrations only on POST", async () => {
  const deps = budget();
  const res = await guard(new Request("https://worker.test/register"), env(), passed, deps);
  assert.equal(await res.text(), "passed");
  assert.equal(deps.taken, 0);
});

test("isDcrEnabled is on only for the value true", () => {
  for (const value of ["true", "TRUE", " true "]) assert.equal(isDcrEnabled({ ALLOW_DCR: value }), true, value);
  for (const value of ["false", "FALSE", " false ", "0", "off", "", undefined]) {
    assert.equal(isDcrEnabled({ ALLOW_DCR: value as string }), false, String(value));
  }
});
