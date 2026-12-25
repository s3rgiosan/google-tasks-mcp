import { test } from "node:test";
import assert from "node:assert/strict";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createMcpHandler, type McpEnv } from "../../src/mcp/handler.ts";

const env = { GOOGLE_CLIENT_ID: "c", GOOGLE_CLIENT_SECRET: "s", TIME_ZONE: "Europe/Lisbon" } as McpEnv;

function ctx(props: unknown): ExecutionContext {
  return { props, waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
}

function rpc(method: string, params: unknown = {}): Request {
  return new Request("https://worker.test/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

const signedIn = ctx({ email: "me@example.com", googleRefreshToken: "r" });
const emptyServer = () => new McpServer({ name: "test-server", version: "0.0.0" });

test("a request without grant props returns 401", async () => {
  const res = await createMcpHandler(emptyServer).fetch(rpc("tools/list"), env, ctx(undefined));
  assert.equal(res.status, 401);
});

test("GET returns 405, since the server is stateless", async () => {
  const res = await createMcpHandler(emptyServer).fetch(new Request("https://worker.test/mcp"), env, signedIn);
  assert.equal(res.status, 405);
  assert.equal(res.headers.get("Allow"), "POST");
});

test("initialize answers with JSON from the server", async () => {
  const res = await createMcpHandler(emptyServer).fetch(
    rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } }),
    env,
    signedIn,
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as { result: { serverInfo: { name: string } } };
  assert.equal(body.result.serverInfo.name, "test-server");
});

test("an unexpected error returns a bare JSON-RPC internal error", async (t) => {
  t.mock.method(console, "error", () => {});
  const handler = createMcpHandler(() => {
    throw new Error("boom at /secret/path.ts:12");
  });
  const res = await handler.fetch(rpc("tools/list"), env, signedIn);
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
});

test("props with an email but no refresh token return 401", async () => {
  const res = await createMcpHandler(emptyServer).fetch(rpc("tools/list"), env, ctx({ email: "me@example.com" }));
  assert.equal(res.status, 401);
});

test("props with a refresh token but no email return 401", async () => {
  const res = await createMcpHandler(emptyServer).fetch(rpc("tools/list"), env, ctx({ googleRefreshToken: "r" }));
  assert.equal(res.status, 401);
});

test("initialize does not start a session", async () => {
  const res = await createMcpHandler(emptyServer).fetch(
    rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } }),
    env,
    signedIn,
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Mcp-Session-Id"), null);
});

test("each request closes its server in the background once", async () => {
  let waited = 0;
  const context = { props: { email: "me@example.com", googleRefreshToken: "r" }, waitUntil: () => waited++, passThroughOnException() {} } as unknown as ExecutionContext;
  const res = await createMcpHandler(emptyServer).fetch(rpc("tools/list"), env, context);
  assert.equal(res.status, 200);
  assert.equal(waited, 1);
});

test("a JSON-RPC batch is refused before a server is made", async () => {
  let made = 0;
  const handler = createMcpHandler(() => (made++, emptyServer()));
  const message = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
  const batch = new Request(rpc("tools/list"), { body: ` ${JSON.stringify([message, { ...message, id: 2 }])}` });
  const res = await handler.fetch(batch, env, signedIn);
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as { error: { code: number } }).error.code, -32600);
  assert.equal(made, 0);
});
