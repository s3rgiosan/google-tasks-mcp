import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { UserProps } from "../auth/flow.js";
import type { McpEnv } from "./handler.js";

/** A new MCP server for one request, acting for the signed-in account. */
export function createServer(_props: UserProps, _env: McpEnv): McpServer {
  return new McpServer({ name: "google-tasks-mcp", version: "0.1.0" });
}
