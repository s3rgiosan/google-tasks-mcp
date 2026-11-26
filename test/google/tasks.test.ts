import { test } from "node:test";
import assert from "node:assert/strict";
import { GoogleApiError, TasksClient } from "../../src/google/tasks.ts";

test("requests carry the bearer token, encode IDs, and refuse redirects", async (t) => {
  let seen: { url: string; init: RequestInit } | undefined;
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    seen = { url: String(url), init };
    return Response.json({ id: "t1" });
  });

  await new TasksClient(async () => "tok").getTask("a/b?c", "t#1");
  assert.equal(seen!.url, "https://tasks.googleapis.com/tasks/v1/lists/a%2Fb%3Fc/tasks/t%231");
  assert.equal((seen!.init.headers as Record<string, string>).Authorization, "Bearer tok");
  assert.equal(seen!.init.redirect, "manual");
});

test("a redirect is an error", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 302, headers: { Location: "https://elsewhere.example" } }));

  await assert.rejects(new TasksClient(async () => "tok").getTask("l", "t"), (e: GoogleApiError) => e.status === 302);
});

test("a timeout is an error", async (t) => {
  t.mock.method(globalThis, "fetch", (_url: URL, init: RequestInit) =>
    new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))),
  );

  await assert.rejects(new TasksClient(async () => "tok", { timeoutMs: 20 }).getTask("l", "t"), (e: Error) => e.name === "TimeoutError");
});

test("an error keeps Google's JSON message and drops any other body", async (t) => {
  t.mock.method(console, "warn", () => {});
  const client = new TasksClient(async () => "tok");

  t.mock.method(globalThis, "fetch", async () => Response.json({ error: { message: "Invalid task list ID" } }, { status: 400 }));
  await assert.rejects(client.getTask("l", "t"), (e: GoogleApiError) => e.status === 400 && e.message === "Invalid task list ID");

  t.mock.restoreAll();
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async () => new Response("<html>secret</html>", { status: 502 }));
  await assert.rejects(client.getTask("l", "t"), (e: GoogleApiError) => e.status === 502 && e.message === "HTTP 502");
});

test("a non-JSON success body is an error that doesn't quote it", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("<html>secret</html>", { status: 200 }));

  await assert.rejects(
    new TasksClient(async () => "tok").getTask("l", "t"),
    (e: GoogleApiError) => !e.message.includes("secret") && /invalid JSON/.test(e.message),
  );
});

test("deleteTask accepts an empty 204", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }));
  assert.equal(await new TasksClient(async () => "tok").deleteTask("l", "t"), undefined);
});

/** Replace fetch with a fake that records the URL and init of each call. */
function recordFetch(t: { mock: { method: (...args: never[]) => unknown } }, body: unknown = {}) {
  const seen: { url: URL; init: RequestInit }[] = [];
  (t.mock.method as (obj: object, name: string, impl: unknown) => unknown)(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    seen.push({ url: new URL(String(url)), init });
    return Response.json(body);
  });
  return seen;
}

test("listTaskLists asks for 100 lists a page and no page token on the first call", async (t) => {
  const seen = recordFetch(t, { items: [] });
  const client = new TasksClient(async () => "tok");

  await client.listTaskLists();
  assert.deepEqual([...seen[0]!.url.searchParams], [["maxResults", "100"]]);
  await client.listTaskLists("p2");
  assert.equal(seen[1]!.url.searchParams.get("maxResults"), "100");
  assert.equal(seen[1]!.url.searchParams.get("pageToken"), "p2");
});

test("a query leaves out parameters that are undefined", async (t) => {
  const seen = recordFetch(t, { items: [] });
  const client = new TasksClient(async () => "tok");

  await client.listTasks("l", { maxResults: 100, pageToken: undefined, dueMin: undefined });
  await client.insertTask("l", { title: "x" });
  assert.deepEqual([...seen[0]!.url.searchParams], [["maxResults", "100"]]);
  assert.equal(seen[1]!.url.search, "");
});

test("requests with a body send it as JSON, and requests without one do not", async (t) => {
  const seen = recordFetch(t, { id: "t1" });
  const client = new TasksClient(async () => "tok");

  await client.insertTask("l", { title: "x" });
  await client.patchTask("l", "t1", { title: "y" });
  await client.getTask("l", "t1");
  const contentType = (index: number) => (seen[index]!.init.headers as Record<string, string>)["Content-Type"];
  assert.equal(seen[0]!.init.method, "POST");
  assert.equal(contentType(0), "application/json");
  assert.equal(seen[1]!.init.method, "PATCH");
  assert.equal(contentType(1), "application/json");
  assert.equal(contentType(2), undefined);
});

test("the client's timeout setting limits how long a request waits", async (t) => {
  t.mock.method(globalThis, "fetch", (_url: URL, init: RequestInit) =>
    new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))),
  );
  const noAnswerInTime = new Promise((_resolve, reject) => setTimeout(() => reject(new Error("the request waited longer than 1 second")), 1000).unref());

  await assert.rejects(
    Promise.race([new TasksClient(async () => "tok", { timeoutMs: 20 }).getTask("l", "t"), noAnswerInTime]),
    (e: Error) => e.name === "TimeoutError",
  );
});
