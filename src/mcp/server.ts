import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { UserProps } from "../auth/flow.js";
import { createAccessTokenProvider } from "../google/oauth.js";
import { TasksClient } from "../google/tasks.js";
import type { McpEnv } from "./handler.js";
import { registerTools, type ToolOptions } from "./tools.js";

export type { ToolOptions };

/** An MCP server with the Google Tasks tools, over one Tasks client. */
export function buildServer(tasks: TasksClient, options: ToolOptions): McpServer {
  const server = new McpServer({ name: "google-tasks-mcp", version: "1.0.0" });
  registerTools(server, tasks, options);
  return server;
}

/** The server for one /mcp request, acting for the signed-in account. */
export function createServer(props: UserProps, env: McpEnv): McpServer {
  // Workers are short-lived, so each request refreshes its own Google access token once.
  const getAccessToken = createAccessTokenProvider({
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    refreshToken: props.googleRefreshToken,
  });
  return buildServer(new TasksClient(getAccessToken), { timeZone: env.TIME_ZONE || "Europe/Lisbon", now: () => new Date() });
}
