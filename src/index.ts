/**
 * Worker entry point. guard() runs first; then OAuthProvider serves the OAuth 2.1 metadata,
 * /token and /register, lets /mcp through only with a valid bearer token, and sends the rest
 * (consent, Google callback) to the auth handler.
 */
import OAuthProvider from "@cloudflare/workers-oauth-provider";
import authHandler, { type AuthEnv } from "./auth/flow.js";
import { guard, isDcrEnabled, type GuardEnv } from "./guard.js";
import { createMcpHandler, type McpEnv } from "./mcp/handler.js";
import { createServer } from "./mcp/server.js";

export interface Env extends AuthEnv, GuardEnv, McpEnv {
  /** Clients, grants and tokens, written by OAuthProvider. */
  OAUTH_KV: KVNamespace;
  AUTH_RATE_LIMITER: RateLimit;
}

/** The library types handlers with an untyped env; ours read the env fields they declare. */
type FetchHandler = ExportedHandler & Required<Pick<ExportedHandler, "fetch">>;

/**
 * Client ID Metadata Documents, the current MCP registration method, always on. Dynamic Client
 * Registration only with ALLOW_DCR, so the metadata never advertises a /register that is off.
 */
function createProvider(dcr: boolean): OAuthProvider {
  return new OAuthProvider({
    apiRoute: "/mcp",
    apiHandler: createMcpHandler(createServer) as unknown as FetchHandler,
    defaultHandler: authHandler as unknown as FetchHandler,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/token",
    clientIdMetadataDocumentEnabled: true,
    ...(dcr ? { clientRegistrationEndpoint: "/register" } : {}),
    scopesSupported: ["tasks"],
  });
}

const providers = { withDcr: createProvider(true), withoutDcr: createProvider(false) };

export default {
  fetch(request, env, ctx) {
    const provider = isDcrEnabled(env) ? providers.withDcr : providers.withoutDcr;
    return guard(request, env, (forwarded) => provider.fetch(forwarded, env, ctx));
  },
} satisfies ExportedHandler<Env>;
