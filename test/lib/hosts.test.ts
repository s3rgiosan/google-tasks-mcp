import { test } from "node:test";
import assert from "node:assert/strict";
import { isAllowedUrl, parseHosts } from "../../src/lib/hosts.ts";

const hosts = parseHosts(" Claude.ai, claude.com ,,");

test("parseHosts trims, lowercases and drops blanks", () => {
  assert.deepEqual(hosts, ["claude.ai", "claude.com"]);
  assert.deepEqual(parseHosts(undefined), []);
});

test("isAllowedUrl accepts https on a listed host", () => {
  assert.equal(isAllowedUrl("https://claude.ai/api/mcp/auth_callback", hosts), true);
  assert.equal(isAllowedUrl("https://claude.com", hosts), true);
});

test("isAllowedUrl rejects other hosts, subdomains and tricks", () => {
  for (const url of [
    "https://evil.example/cb",
    "https://sub.claude.ai/cb",
    "https://claude.ai.evil.example/cb",
    "https://claude.ai@evil.example/cb",
    "http://claude.ai/cb",
    "javascript:alert(1)",
    "not a url",
    "null",
  ]) {
    assert.equal(isAllowedUrl(url, hosts), false, url);
  }
  assert.equal(isAllowedUrl("https://claude.ai/cb", []), false);
});

test("isAllowedUrl accepts http only on a listed loopback host", () => {
  const local = parseHosts("localhost,127.0.0.1");
  assert.equal(isAllowedUrl("http://localhost:6274/oauth/callback", local), true);
  assert.equal(isAllowedUrl("http://127.0.0.1:3000/cb", local), true);
  assert.equal(isAllowedUrl("http://localhost:6274/cb", hosts), false);
});
