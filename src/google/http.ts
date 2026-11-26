/**
 * fetch for Google endpoints: a timeout, no redirects (a redirect would carry the bearer token to
 * another URL), and JSON parsing that never quotes a response body in an error.
 */

/** How long to wait for Google before giving up. */
export const GOOGLE_TIMEOUT_MS = 10_000;

export function googleFetch(url: string | URL, init: RequestInit = {}, timeoutMs = GOOGLE_TIMEOUT_MS): Promise<Response> {
  return fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
}

/** Parse a JSON body, or return undefined for an empty one. Throws `onInvalid()` for anything else. */
export async function readJson<T>(response: Response, onInvalid: () => Error): Promise<T | undefined> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw onInvalid();
  }
}
