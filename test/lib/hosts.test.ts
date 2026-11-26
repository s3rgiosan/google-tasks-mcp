import { test } from "node:test";
import assert from "node:assert/strict";
import { isAllowedOrigin, isAllowedRedirectUri, parseList } from "../../src/lib/hosts.ts";

const CALLBACKS = parseList(" https://claude.ai/api/mcp/auth_callback, https://claude.com/api/mcp/auth_callback ,,");

test("parseList trims and drops blanks", () => {
  assert.deepEqual(CALLBACKS, ["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"]);
  assert.deepEqual(parseList(undefined), []);
});

test("isAllowedRedirectUri accepts only the listed URIs, exactly", () => {
  assert.equal(isAllowedRedirectUri("https://claude.ai/api/mcp/auth_callback", CALLBACKS), true);
  assert.equal(isAllowedRedirectUri("https://claude.com/api/mcp/auth_callback", CALLBACKS), true);
  for (const uri of [
    "https://claude.ai/anything?x=1",
    "https://claude.ai:8443/api/mcp/auth_callback",
    "https://x@claude.ai/api/mcp/auth_callback",
    "https://claude.ai/api/mcp/auth_callback?x=1",
    "https://claude.ai/api/mcp/auth_callback#f",
    "https://sub.claude.ai/api/mcp/auth_callback",
    "http://claude.ai/api/mcp/auth_callback",
    "not a url",
  ]) {
    assert.equal(isAllowedRedirectUri(uri, CALLBACKS), false, uri);
  }
});

test("isAllowedRedirectUri with 'loopback' accepts http on localhost or 127.0.0.1, any port", () => {
  const local = parseList("loopback");
  assert.equal(isAllowedRedirectUri("http://localhost:6274/oauth/callback", local), true);
  assert.equal(isAllowedRedirectUri("http://127.0.0.1:3000/cb", local), true);
  assert.equal(isAllowedRedirectUri("http://evil.example/cb", local), false);
  assert.equal(isAllowedRedirectUri("http://localhost:6274/cb", CALLBACKS), false);
});

test("isAllowedOrigin accepts only the listed origins, exactly", () => {
  const origins = parseList("https://claude.ai,https://claude.com");
  assert.equal(isAllowedOrigin("https://claude.ai", origins), true);
  for (const origin of ["https://claude.ai:8443", "https://sub.claude.ai", "http://claude.ai", "null", "https://evil.example"]) {
    assert.equal(isAllowedOrigin(origin, origins), false, origin);
  }
  assert.equal(isAllowedOrigin("http://localhost:6274", parseList("loopback")), true);
});
