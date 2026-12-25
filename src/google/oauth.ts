/**
 * Google OAuth 2.0 client for the sign-in and for refreshing the Tasks access token.
 */
import { googleFetch, readJson } from "./http.js";

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const USERINFO_ENDPOINT = "https://openidconnect.googleapis.com/v1/userinfo";

const TASKS_SCOPE = "https://www.googleapis.com/auth/tasks";
/** `openid` and `email` identify the account; the Tasks scope is the only data access. */
export const GOOGLE_SCOPES = ["openid", "email", TASKS_SCOPE];

export interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  /** The granted scopes, separated by spaces. */
  scope?: string;
}

export interface ClientCredentials {
  clientId: string;
  clientSecret: string;
}

/** A failed call to Google's OAuth endpoints. `code` is Google's error code, such as "invalid_grant". */
export class GoogleAuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "GoogleAuthError";
  }
}

/**
 * Whether the user granted Google Tasks access, which is a separate checkbox on Google's consent
 * screen. OAuth lets a server leave out `scope` when it granted everything requested.
 */
export function hasTasksScope(token: TokenResponse): boolean {
  return token.scope === undefined || token.scope.split(" ").includes(TASKS_SCOPE);
}

export function buildAuthUrl(params: { clientId: string; redirectUri: string; state: string }): string {
  const url = new URL(AUTH_ENDPOINT);
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_SCOPES.join(" "));
  url.searchParams.set("state", params.state);
  // Offline access with a forced consent screen, so Google always returns a refresh token.
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  return url.toString();
}

export function exchangeCode(params: ClientCredentials & { code: string; redirectUri: string }): Promise<TokenResponse> {
  return postToken({
    client_id: params.clientId,
    client_secret: params.clientSecret,
    code: params.code,
    redirect_uri: params.redirectUri,
    grant_type: "authorization_code",
  });
}

export function refreshAccessToken(params: ClientCredentials & { refreshToken: string }): Promise<TokenResponse> {
  return postToken({
    client_id: params.clientId,
    client_secret: params.clientSecret,
    refresh_token: params.refreshToken,
    grant_type: "refresh_token",
  });
}

/** The signed-in account's email, and whether Google verified it. */
export async function fetchUserInfo(accessToken: string): Promise<{ email: string; verified: boolean }> {
  const response = await googleFetch(USERINFO_ENDPOINT, { headers: { Authorization: `Bearer ${accessToken}` } });
  const invalid = () => new GoogleAuthError("invalid_response", "Google user info returned invalid JSON.");
  if (!response.ok) throw new GoogleAuthError("userinfo_failed", `Google user info returned HTTP ${response.status}.`);
  const info = await readJson<{ email?: unknown; email_verified?: unknown }>(response, invalid);
  if (typeof info?.email !== "string" || !info.email) throw new GoogleAuthError("no_email", "Google user info had no email.");
  return { email: info.email, verified: info.email_verified === true };
}

/**
 * A function that returns a valid access token. It refreshes on first use and one minute before
 * expiry, and concurrent callers share one refresh.
 */
export function createAccessTokenProvider(params: ClientCredentials & { refreshToken: string }): () => Promise<string> {
  let cached: { token: string; expiresAt: number } | null = null;
  let inflight: Promise<string> | null = null;
  return async () => {
    if (cached && Date.now() < cached.expiresAt) return cached.token;
    inflight ??= refreshAccessToken(params)
      .then((token) => {
        cached = { token: token.access_token, expiresAt: Date.now() + (token.expires_in - 60) * 1000 };
        return cached.token;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };
}

async function postToken(body: Record<string, string>): Promise<TokenResponse> {
  const response = await googleFetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
  // The body can hold token material, so errors carry only Google's error code.
  const invalid = () => new GoogleAuthError("invalid_response", "Google token endpoint returned invalid JSON.");
  const data = await readJson<Partial<TokenResponse> & { error?: unknown }>(response, invalid);
  if (!response.ok) {
    const code = typeof data?.error === "string" ? data.error : `http_${response.status}`;
    throw new GoogleAuthError(code, `Google token endpoint returned HTTP ${response.status} (${code}).`);
  }
  if (typeof data?.access_token !== "string" || typeof data.expires_in !== "number") throw invalid();
  return data as TokenResponse;
}
