/**
 * The browser side of the OAuth flow: consent page, hand-off to Google, and the Google callback.
 *
 * To Claude, this Worker is the authorization server, and Google proves who the user is. The
 * flow state lives in one sealed, HttpOnly, SameSite=Lax cookie, so /authorize writes nothing to
 * KV. The cookie binds every step to the browser that started it:
 *   1. GET /authorize validates the request and shows the consent page with a nonce.
 *   2. POST /authorize needs that cookie and nonce. Approve sends the browser to Google with a
 *      new state, sealed in the cookie for step 3.
 *   3. GET /callback needs the cookie and the matching state, then checks the Google account.
 * Only the one allowed, verified Google account can finish. Its refresh token goes into the
 * library's encrypted grant and never reaches Claude.
 */
import type { AuthRequest, OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { readCookie, cookieHeader } from "../lib/cookies.js";
import { randomToken, safeEqual, seal, unseal } from "../lib/crypto.js";
import { isAllowedRedirectUri, parseList } from "../lib/hosts.js";
import { escapeHtml, htmlPage } from "../lib/html.js";
import { homePage, PRIVACY_PAGE, TERMS_PAGE } from "../pages.js";
import { buildAuthUrl, exchangeCode, fetchUserInfo, hasTasksScope, type TokenResponse } from "../google/oauth.js";

export const AUTH_COOKIE = "__Host-gtasks_auth";
const COOKIE_PURPOSE = "authorize";
const FLOW_TTL_SECONDS = 600;
/** Pages without side effects, which also answer HEAD. */
const PUBLIC_PAGES = new Set(["/", "/privacy", "/terms", "/health"]);
const CLEAR_COOKIE = cookieHeader(AUTH_COOKIE, "", 0);
/**
 * The one user's ID in the library. The library puts it in plaintext in authorization codes,
 * tokens and KV keys, so it carries no personal data; the email stays in the encrypted props.
 */
const USER_ID = "owner";

export interface AuthEnv {
  OAUTH_PROVIDER: Pick<OAuthHelpers, "parseAuthRequest" | "lookupClient" | "completeAuthorization" | "listUserGrants" | "revokeGrant">;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  /** The one Google account that may authorize. */
  ALLOWED_EMAIL: string;
  /** Comma-separated redirect URIs that MCP clients may use, matched exactly. */
  ALLOWED_REDIRECT_URIS: string;
  /** Key material for the flow cookie, at least 32 characters. */
  SESSION_SECRET: string;
}

/** The Google calls the callback makes, injectable for tests. */
export interface GoogleSignIn {
  exchangeCode(code: string, redirectUri: string): Promise<TokenResponse>;
  fetchUserInfo(accessToken: string): Promise<{ email: string; verified: boolean }>;
}

/** Grant props, decrypted into ctx.props on /mcp. */
export interface UserProps {
  email: string;
  googleRefreshToken: string;
}

interface FlowState {
  stage: "consent" | "google";
  authRequest: AuthRequest;
  clientName: string;
  /** The consent form's nonce in the consent stage, the Google state in the Google stage. */
  nonce: string;
}

function defaultGoogle(env: AuthEnv): GoogleSignIn {
  const credentials = { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET };
  return {
    exchangeCode: (code, redirectUri) => exchangeCode({ ...credentials, code, redirectUri }),
    fetchUserInfo,
  };
}

export function createAuthHandler(makeGoogle: (env: AuthEnv) => GoogleSignIn = defaultGoogle) {
  return {
    async fetch(request: Request, env: AuthEnv): Promise<Response> {
      try {
        return await route(request, env, makeGoogle);
      } catch (error) {
        // For example, a SESSION_SECRET that is too short. Detail stays in the Worker log.
        console.error("Auth request failed", error);
        return htmlPage("<h1>Something went wrong</h1><p>Start the connection again from Claude.</p>", 500, { "Set-Cookie": CLEAR_COOKIE });
      }
    },
  };
}

async function route(request: Request, env: AuthEnv, makeGoogle: (env: AuthEnv) => GoogleSignIn): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "HEAD" && PUBLIC_PAGES.has(url.pathname)) {
    const response = await route(new Request(request, { method: "GET" }), env, makeGoogle);
    return new Response(null, response);
  }
  switch (`${request.method} ${url.pathname}`) {
    case "GET /authorize":
      return showConsent(request, env);
    case "POST /authorize":
      return decide(request, env);
    case "GET /callback":
      return handleCallback(request, env, makeGoogle(env));
    case "GET /health":
      return new Response("ok", { headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
    case "GET /":
      return htmlPage(homePage(new URL("/mcp", url).toString()));
    case "GET /privacy":
      return htmlPage(PRIVACY_PAGE);
    case "GET /terms":
      return htmlPage(TERMS_PAGE);
    default:
      return htmlPage("<h1>Not found</h1>", 404);
  }
}

export default createAuthHandler();

async function showConsent(request: Request, env: AuthEnv): Promise<Response> {
  const allowedUris = parseList(env.ALLOWED_REDIRECT_URIS);
  let authRequest: AuthRequest;
  try {
    authRequest = await env.OAUTH_PROVIDER.parseAuthRequest(request);
  } catch (error) {
    return authorizeError(error, allowedUris);
  }

  if (!isAllowedRedirectUri(authRequest.redirectUri, allowedUris)) {
    return htmlPage(
      `<h1>Redirect not allowed</h1><p>This server only returns authorizations to approved MCP clients. ` +
        `<code>${escapeHtml(authRequest.redirectUri)}</code> is not one of them.</p>`,
      400,
    );
  }
  // The library requires PKCE only from public clients. This server requires it from all.
  if (!authRequest.codeChallenge) {
    return htmlPage("<h1>Invalid request</h1><p>PKCE is required: send code_challenge with code_challenge_method=S256.</p>", 400);
  }
  let client: Awaited<ReturnType<AuthEnv["OAUTH_PROVIDER"]["lookupClient"]>>;
  try {
    client = await env.OAUTH_PROVIDER.lookupClient(authRequest.clientId);
  } catch (error) {
    return authorizeError(error, allowedUris);
  }
  if (!client) return htmlPage("<h1>Unknown client</h1><p>This request came from an unregistered client.</p>", 400);

  const state: FlowState = { stage: "consent", authRequest, clientName: client.clientName || authRequest.clientId, nonce: randomToken() };
  const cookie = await seal(state, env.SESSION_SECRET, COOKIE_PURPOSE, FLOW_TTL_SECONDS);
  return htmlPage(
    `<h1>Connect Google Tasks?</h1>` +
      `<p><strong>${escapeHtml(state.clientName)}</strong> wants to read and edit your Google Tasks.</p>` +
      `<p>Client ID: <code>${escapeHtml(authRequest.clientId)}</code></p>` +
      `<p>After you approve, you sign in with Google, and access goes back to <code>${escapeHtml(authRequest.redirectUri)}</code>.</p>` +
      `<p>If you didn't just try to connect this, click Deny.</p>` +
      `<form method="post" action="/authorize" class="row">` +
      `<input type="hidden" name="nonce" value="${escapeHtml(state.nonce)}">` +
      `<button class="primary" type="submit" name="decision" value="approve">Approve</button>` +
      `<button type="submit" name="decision" value="deny">Deny</button>` +
      `</form>`,
    200,
    { "Set-Cookie": cookieHeader(AUTH_COOKIE, cookie, FLOW_TTL_SECONDS) },
  );
}

/** A parse failure: back to the client when its redirect is safe to use, else a local page. */
function authorizeError(error: unknown, allowedUris: string[]): Response {
  if (!isAuthorizationError(error)) {
    // For example, a Client ID Metadata Document that couldn't be fetched.
    console.error("Authorization request failed", error);
    return htmlPage("<h1>Invalid request</h1><p>The client's details couldn't be read. Start the connection again from Claude.</p>", 400);
  }
  if (!error.redirectUri || !isAllowedRedirectUri(error.redirectUri, allowedUris)) {
    return htmlPage(`<h1>Invalid request</h1><p>${escapeHtml(error.description)}</p>`, 400);
  }
  const url = new URL(error.redirectUri);
  url.searchParams.set("error", error.code);
  url.searchParams.set("error_description", error.description);
  if (error.state) url.searchParams.set("state", error.state);
  if (error.issuer) url.searchParams.set("iss", error.issuer);
  return redirect(url.toString());
}

interface AuthorizationErrorLike {
  code: string;
  description: string;
  redirectUri?: string;
  state?: string;
  issuer?: string;
}

/** The library's AuthorizationError, recognized by name so this module doesn't load the library. */
function isAuthorizationError(error: unknown): error is Error & AuthorizationErrorLike {
  return error instanceof Error && error.name === "AuthorizationError" && typeof (error as Partial<AuthorizationErrorLike>).code === "string";
}

async function decide(request: Request, env: AuthEnv): Promise<Response> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return expired();
  }
  const nonce = form.get("nonce");
  const state = await readFlow(request, env, "consent");
  if (!state || typeof nonce !== "string" || !safeEqual(nonce, state.nonce)) return expired();

  if (form.get("decision") !== "approve") {
    return clientError(state.authRequest, "access_denied", "The user denied the request.");
  }

  const next: FlowState = { ...state, stage: "google", nonce: randomToken() };
  const cookie = await seal(next, env.SESSION_SECRET, COOKIE_PURPOSE, FLOW_TTL_SECONDS);
  const location = buildAuthUrl({ clientId: env.GOOGLE_CLIENT_ID, redirectUri: callbackUrl(request), state: next.nonce });
  return redirect(location, { "Set-Cookie": cookieHeader(AUTH_COOKIE, cookie, FLOW_TTL_SECONDS) });
}

async function handleCallback(request: Request, env: AuthEnv, google: GoogleSignIn): Promise<Response> {
  const url = new URL(request.url);
  const returnedState = url.searchParams.get("state");
  const state = await readFlow(request, env, "google");
  if (!state || !returnedState || !safeEqual(returnedState, state.nonce)) return expired();

  const googleError = url.searchParams.get("error");
  if (googleError) return clientError(state.authRequest, "access_denied", `Google returned: ${googleError}`);
  const code = url.searchParams.get("code");
  if (!code) return htmlPage("<h1>Bad response</h1><p>Google did not return an authorization code.</p>", 400, { "Set-Cookie": CLEAR_COOKIE });

  try {
    const token = await google.exchangeCode(code, callbackUrl(request));
    if (!token.refresh_token) {
      return htmlPage(
        "<h1>No refresh token</h1><p>Google didn't return a refresh token. Remove this app at " +
          '<a href="https://myaccount.google.com/permissions">Google account permissions</a>, then connect again.</p>',
        400,
        { "Set-Cookie": CLEAR_COOKIE },
      );
    }

    const { email, verified } = await google.fetchUserInfo(token.access_token);
    if (!isAllowedAccount(email, verified, env.ALLOWED_EMAIL)) {
      return htmlPage(`<h1>Not allowed</h1><p><code>${escapeHtml(email)}</code> is not authorized to use this server.</p>`, 403, {
        "Set-Cookie": CLEAR_COOKIE,
      });
    }

    // Checked before anything is stored or revoked, so the owner's earlier grant keeps working.
    if (!hasTasksScope(token)) {
      return htmlPage(
        "<h1>Google Tasks access not granted</h1><p>Start the connection again from Claude, and tick the Google Tasks permission on Google's screen.</p>",
        400,
        { "Set-Cookie": CLEAR_COOKIE },
      );
    }

    // Listed first and revoked after, so a failure to list leaves the owner's old grant working.
    const earlierGrants = await listGrantIds(env, USER_ID);
    const props: UserProps = { email: email.trim().toLowerCase(), googleRefreshToken: token.refresh_token };
    const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
      request: state.authRequest,
      userId: USER_ID,
      metadata: { clientName: state.clientName },
      scope: state.authRequest.scope.filter((scope) => scope === "tasks"),
      props,
    });
    await revokeGrants(env, earlierGrants);
    return redirect(redirectTo, { "Set-Cookie": CLEAR_COOKIE });
  } catch (error) {
    console.error("Google sign-in failed", error instanceof Error ? error.name : typeof error);
    return clientError(state.authRequest, "server_error", "Google sign-in failed. Try again.");
  }
}

/** Whether the verified Google email equals ALLOWED_EMAIL, ignoring case and spaces. */
function isAllowedAccount(email: string, verified: boolean, allowedEmail: string): boolean {
  const allowed = allowedEmail.trim().toLowerCase();
  return verified && allowed !== "" && email.trim().toLowerCase() === allowed;
}

/**
 * Every grant the user holds, whichever client it was issued to, so a new sign-in leaves one live
 * grant. KV listing is eventually consistent, so a grant made in the last minute can be missed.
 */
async function listGrantIds(env: AuthEnv, userId: string): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.OAUTH_PROVIDER.listUserGrants(userId, cursor ? { cursor } : {});
    ids.push(...page.items.map((grant) => grant.id));
    cursor = page.cursor;
  } while (cursor);
  return ids;
}

/** Revoke earlier grants. The new grant already works, so a failure is logged and the sign-in goes on. */
async function revokeGrants(env: AuthEnv, ids: string[]): Promise<void> {
  for (const id of ids) {
    try {
      await env.OAUTH_PROVIDER.revokeGrant(id, USER_ID);
    } catch (error) {
      console.error("Revoking an earlier grant failed", error instanceof Error ? error.name : typeof error);
    }
  }
}

async function readFlow(request: Request, env: AuthEnv, stage: FlowState["stage"]): Promise<FlowState | null> {
  const token = readCookie(request.headers.get("Cookie"), AUTH_COOKIE);
  if (!token) return null;
  const state = await unseal<FlowState>(token, env.SESSION_SECRET, COOKIE_PURPOSE);
  return state?.stage === stage ? state : null;
}

function expired(): Response {
  return htmlPage("<h1>Session expired</h1><p>This sign-in is no longer valid. Start the connection again from Claude.</p>", 400, {
    "Set-Cookie": CLEAR_COOKIE,
  });
}

/** Redirect to the client's validated redirect URI with an OAuth error. */
function clientError(authRequest: AuthRequest, code: string, description: string): Response {
  const url = new URL(authRequest.redirectUri);
  url.searchParams.set("error", code);
  url.searchParams.set("error_description", description);
  if (authRequest.state) url.searchParams.set("state", authRequest.state);
  if (authRequest.issuer) url.searchParams.set("iss", authRequest.issuer);
  return redirect(url.toString(), { "Set-Cookie": CLEAR_COOKIE });
}

function callbackUrl(request: Request): string {
  return new URL("/callback", request.url).toString();
}

function redirect(location: string, headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "no-store", ...headers } });
}
