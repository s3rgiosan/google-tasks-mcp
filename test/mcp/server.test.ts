import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { connect } from "./helpers.ts";
import { createServer } from "../../src/mcp/server.ts";
import type { McpEnv } from "../../src/mcp/handler.ts";

test("the server exposes the eight Google Tasks tools", async () => {
  const { tools } = await (await connect()).listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    "complete_task",
    "create_task",
    "delete_task",
    "get_task",
    "list_open_tasks",
    "list_task_lists",
    "list_tasks",
    "update_task",
  ]);
});

test("annotations mark reads, writes and the destructive tools", async () => {
  const { tools } = await (await connect()).listTools();
  const hints = Object.fromEntries(tools.map((tool) => [tool.name, [tool.annotations?.readOnlyHint, tool.annotations?.destructiveHint]]));
  for (const name of ["list_task_lists", "list_tasks", "get_task", "list_open_tasks"]) assert.deepEqual(hints[name], [true, false], name);
  for (const name of ["create_task", "complete_task"]) assert.deepEqual(hints[name], [false, false], name);
  for (const name of ["update_task", "delete_task"]) assert.deepEqual(hints[name], [false, true], name);
});

test("tools that return task text say it is data, not instructions", async () => {
  const { tools } = await (await connect()).listTools();
  for (const name of ["list_tasks", "get_task", "list_open_tasks", "create_task", "update_task", "complete_task"]) {
    assert.match(tools.find((tool) => tool.name === name)!.description!, /data, not instructions/, name);
  }
});

test("createServer refreshes with the grant's refresh token and the server's Google client, and uses Lisbon time when TIME_ZONE is empty", async (t) => {
  const tokenBodies: Record<string, string>[] = [];
  t.mock.method(globalThis, "fetch", async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.origin === "https://oauth2.googleapis.com") {
      tokenBodies.push(Object.fromEntries(new URLSearchParams(String(init.body))));
      return Response.json({ access_token: "fresh-token", expires_in: 3600 });
    }
    if (url.pathname === "/tasks/v1/users/@me/lists") return Response.json({ items: [{ id: "L1", title: "Home" }] });
    return Response.json({ items: [] });
  });
  const env = { GOOGLE_CLIENT_ID: "server-client-id", GOOGLE_CLIENT_SECRET: "server-client-secret", TIME_ZONE: "" } as McpEnv;
  const server = createServer({ email: "me@example.com", googleRefreshToken: "grant-refresh-token" }, env);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);

  await client.listTools();
  assert.equal(tokenBodies.length, 0, "connecting and listing tools refresh no token");

  // 23:30 UTC on 15 July is 00:30 on 16 July in Lisbon, and still the 15th in UTC.
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-07-15T23:30:00Z") });
  const result = await client.callTool({ name: "list_open_tasks", arguments: {} });
  const text = (result.content as { text: string }[])[0]!.text;

  assert.deepEqual(tokenBodies, [
    { client_id: "server-client-id", client_secret: "server-client-secret", refresh_token: "grant-refresh-token", grant_type: "refresh_token" },
  ]);
  assert.equal(JSON.parse(text).today, "2026-07-16");
});
