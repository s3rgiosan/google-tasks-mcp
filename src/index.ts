/**
 * Worker entry point. See app.ts for the request path: guard(), then OAuthProvider, which serves
 * the OAuth 2.1 metadata, /token and /register, lets /mcp through only with a valid bearer token,
 * and sends the rest (consent, Google callback) to the auth handler.
 */
import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { createApp, providerOptions, type AppEnv } from "./app.js";
import authHandler, { type AuthEnv } from "./auth/flow.js";
import { createMcpHandler, type McpEnv } from "./mcp/handler.js";
import { createServer } from "./mcp/server.js";

export { RegistrationBudget } from "./registration-budget.js";

export interface Env extends AuthEnv, AppEnv, McpEnv {
  /** Clients, grants and tokens, written by OAuthProvider. */
  OAUTH_KV: KVNamespace;
  AUTH_RATE_LIMITER: RateLimit;
}

/** The library types handlers with an untyped env; ours read the env fields they declare. */
type FetchHandler = ExportedHandler & Required<Pick<ExportedHandler, "fetch">>;

const handlers = {
  api: createMcpHandler(createServer) as unknown as FetchHandler,
  auth: authHandler as unknown as FetchHandler,
};

const app = createApp((dcr) => new OAuthProvider(providerOptions(dcr, handlers)));

export default {
  fetch(request, env, ctx) {
    return app.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
