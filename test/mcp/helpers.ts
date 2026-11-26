import { mock } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer, type ToolOptions } from "../../src/mcp/server.ts";
import { TasksClient } from "../../src/google/tasks.ts";

/** An MCP client connected to a fresh server over an in-memory transport. */
export async function connect(options: Partial<ToolOptions> = {}): Promise<Client> {
  const server = buildServer(new TasksClient(async () => "token"), {
    timeZone: "Europe/Lisbon",
    now: () => new Date("2026-07-15T12:00:00Z"),
    ...options,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

export interface SeenRequest {
  method: string;
  url: URL;
  body: unknown;
}

/** Replace fetch with a fake Google Tasks API. Every request is recorded. */
export function fakeGoogle(route: (req: SeenRequest) => Response | Promise<Response>): SeenRequest[] {
  const seen: SeenRequest[] = [];
  mock.method(globalThis, "fetch", async (input: URL | string, init: RequestInit = {}) => {
    const req = {
      method: init.method ?? "GET",
      url: new URL(String(input)),
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    };
    seen.push(req);
    return route(req);
  });
  return seen;
}

/** Call a tool and return its text and error flag. */
export async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text: string }[];
  return { text: content[0]!.text, isError: result.isError === true };
}

export const json = (body: unknown, status = 200) => Response.json(body, { status });
