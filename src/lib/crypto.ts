/**
 * Sealed tokens (AES-GCM, key derived with HKDF from a secret and a purpose), random tokens and
 * a constant-time compare. Web Crypto only, so it runs on Workers and under Node.
 */

const MIN_SECRET_LENGTH = 32;
const IV_BYTES = 12;
const encoder = new TextEncoder();

interface Sealed {
  /** Expiry, in milliseconds since the epoch. */
  exp: number;
  value: unknown;
}

/** Encrypt and authenticate `value` so only a holder of `secret` can read it, until `ttlSeconds` pass. */
export async function seal(value: unknown, secret: string, purpose: string, ttlSeconds: number, now = Date.now()): Promise<string> {
  const key = await deriveKey(secret, purpose);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const plaintext = encoder.encode(JSON.stringify({ exp: now + ttlSeconds * 1000, value } satisfies Sealed));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext));
  const token = new Uint8Array(IV_BYTES + ciphertext.length);
  token.set(iv);
  token.set(ciphertext, IV_BYTES);
  return toBase64Url(token);
}

/** The sealed value, or null when the token is malformed, tampered with, for another purpose, or expired. */
export async function unseal<T>(token: string, secret: string, purpose: string, now = Date.now()): Promise<T | null> {
  const bytes = fromBase64Url(token);
  if (!bytes || bytes.length <= IV_BYTES) return null;
  const key = await deriveKey(secret, purpose);
  try {
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, IV_BYTES) }, key, bytes.slice(IV_BYTES));
    const sealed = JSON.parse(new TextDecoder().decode(plaintext)) as Sealed;
    if (typeof sealed.exp !== "number" || sealed.exp <= now) return null;
    return sealed.value as T;
  } catch {
    return null;
  }
}

/** 32 random bytes, base64url. */
export function randomToken(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/** Compare two strings in time that doesn't depend on where they differ. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function deriveKey(secret: string, purpose: string): Promise<CryptoKey> {
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`SESSION_SECRET must be at least ${MIN_SECRET_LENGTH} characters.`);
  }
  const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: encoder.encode("google-tasks-mcp"), info: encoder.encode(purpose) },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}
