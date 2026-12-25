import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp, providerOptions, type AppEnv } from "../src/app.ts";

const handlers = { api: { fetch: async () => new Response("api") }, auth: { fetch: async () => new Response("auth") } };

test("providerOptions routes /mcp to the API handler and turns on CIMD, without plain PKCE", () => {
  const options = providerOptions(true, handlers);
  assert.equal(options.apiRoute, "/mcp");
  assert.equal(options.apiHandler, handlers.api);
  assert.equal(options.defaultHandler, handlers.auth);
  assert.equal(options.authorizeEndpoint, "/authorize");
  assert.equal(options.tokenEndpoint, "/token");
  assert.equal(options.clientIdMetadataDocumentEnabled, true);
  assert.deepEqual(options.scopesSupported, ["tasks"]);
  assert.equal(options.clientRegistrationEndpoint, "/register");
  assert.notEqual((options as { allowPlainPKCE?: boolean }).allowPlainPKCE, true);
  assert.equal("clientRegistrationEndpoint" in providerOptions(false, handlers), false);
});

interface Seen {
  dcr: boolean[];
  forwarded: string[];
  budgetKeys: string[];
}

function app(): { fetch: ReturnType<typeof createApp>["fetch"]; seen: Seen } {
  const seen: Seen = { dcr: [], forwarded: [], budgetKeys: [] };
  const made = createApp((dcr) => {
    seen.dcr.push(dcr);
    return { fetch: async (request: Request) => (seen.forwarded.push(`${dcr} ${new URL(request.url).pathname}`), new Response("provider")) };
  });
  return { fetch: made.fetch, seen };
}

function env(overrides: Partial<AppEnv> = {}): AppEnv {
  return {
    ALLOWED_ORIGINS: "https://claude.ai",
    ALLOWED_REDIRECT_URIS: "https://claude.ai/api/mcp/auth_callback",
    ALLOW_DCR: "true",
    REGISTRATIONS_PER_DAY: "20",
    AUTH_RATE_LIMITER: { limit: async () => ({ success: true }) },
    REGISTRATION_BUDGET: {
      idFromName: (name: string) => name,
      get: () => ({ take: async (limit: number) => limit > 0 }),
    },
    ...overrides,
  } as unknown as AppEnv;
}

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

test("the app runs the guard before the provider", async () => {
  const { fetch, seen } = app();
  const res = await fetch(new Request("https://w.test/mcp", { method: "POST", headers: { Origin: "https://evil.example" } }), env(), ctx);
  assert.equal(res.status, 403);
  assert.equal((await fetch(new Request("https://w.test/mcp/x", { method: "POST" }), env(), ctx)).status, 404);
  assert.deepEqual(seen.forwarded, []);
});

test("the app picks the provider by ALLOW_DCR and forwards allowed requests", async () => {
  const { fetch, seen } = app();
  assert.equal(await (await fetch(new Request("https://w.test/mcp", { method: "POST" }), env(), ctx)).text(), "provider");
  assert.equal(await (await fetch(new Request("https://w.test/mcp", { method: "POST" }), env({ ALLOW_DCR: "false" }), ctx)).text(), "provider");
  assert.deepEqual(seen.forwarded, ["true /mcp", "false /mcp"]);
  assert.deepEqual(seen.dcr.sort(), [false, true], "one provider of each kind, built once");
});

test("the app sends accepted registrations through the daily budget", async () => {
  const { fetch, seen } = app();
  const body = JSON.stringify({ redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] });
  const register = () => new Request("https://w.test/register", { method: "POST", headers: { "Content-Type": "application/json" }, body });

  assert.equal(await (await fetch(register(), env(), ctx)).text(), "provider");
  const refused = await fetch(register(), env({ REGISTRATIONS_PER_DAY: "0" }), ctx);
  assert.equal(refused.status, 429);
  assert.deepEqual(seen.forwarded, ["true /register"]);
});
