/**
 * The MCP endpoint (/mcp). OAuthProvider calls it only with a valid bearer token, and passes the
 * decrypted grant props in ctx.props.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { UserProps } from "../auth/flow.js";

export interface McpEnv {
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  /** IANA time zone for "today" and "overdue". */
  TIME_ZONE: string;
}

export type ServerFactory = (props: UserProps, env: McpEnv) => McpServer;

export function createMcpHandler(makeServer: ServerFactory) {
  return {
    async fetch(request: Request, env: McpEnv, ctx: ExecutionContext): Promise<Response> {
      try {
        return await handle(request, env, ctx, makeServer);
      } catch (error) {
        // Detail stays in the Worker log.
        console.error("MCP request failed", error);
        return Response.json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null }, { status: 500 });
      }
    },
  };
}

async function handle(request: Request, env: McpEnv, ctx: ExecutionContext, makeServer: ServerFactory): Promise<Response> {
  const props = ctx.props as Partial<UserProps> | undefined;
  if (!props?.email || !props.googleRefreshToken) {
    return Response.json({ error: "No authorization found. Reconnect the connector." }, { status: 401 });
  }

  // Stateless: no standalone SSE stream, so GET gets 405 as the spec allows.
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });

  // The Google request budget is per tool call, so one POST may hold only one message.
  const body = await request.clone().text();
  if (body.trimStart().startsWith("[")) {
    return Response.json({ jsonrpc: "2.0", error: { code: -32600, message: "Batch requests are not supported" }, id: null }, { status: 400 });
  }

  const server = makeServer(props as UserProps, env);
  // No session IDs: each POST is a complete JSON-RPC exchange with a JSON response.
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const response = await transport.handleRequest(request);
  ctx.waitUntil(server.close());
  return response;
}
