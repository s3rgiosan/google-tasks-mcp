import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { call, connect, fakeGoogle, json } from "./helpers.ts";
import { GoogleAuthError } from "../../src/google/oauth.ts";
import { buildServer } from "../../src/mcp/server.ts";
import { TasksClient } from "../../src/google/tasks.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

afterEach(() => mock.restoreAll());

const LISTS = "/tasks/v1/users/@me/lists";

test("list_task_lists pages through every list", async () => {
  const seen = fakeGoogle((req) =>
    req.url.searchParams.get("pageToken") === "p2"
      ? json({ items: [{ id: "L2", title: "Work", updated: "x" }] })
      : json({ items: [{ id: "L1", title: "Home" }], nextPageToken: "p2" }),
  );

  const { text } = await call(await connect(), "list_task_lists");
  assert.deepEqual(JSON.parse(text), { lists: [{ id: "L1", title: "Home" }, { id: "L2", title: "Work" }] });
  assert.equal(seen.length, 2);
});

test("list_tasks asks for open tasks in the default list, with inclusive due filters", async () => {
  const seen = fakeGoogle(() => json({ items: [{ id: "t1", title: "A", due: "2026-07-16T00:00:00.000Z", status: "needsAction", etag: "e" }] }));

  const { text } = await call(await connect(), "list_tasks", { due_after: "2026-07-01", due_before: "2026-07-16" });
  const params = seen[0]!.url.searchParams;
  assert.equal(seen[0]!.url.pathname, "/tasks/v1/lists/%40default/tasks");
  assert.equal(params.get("showCompleted"), "false");
  assert.equal(params.get("dueMin"), "2026-06-30T12:00:00.000Z");
  assert.equal(params.get("dueMax"), "2026-07-16T12:00:00.000Z");
  assert.deepEqual(JSON.parse(text), { tasks: [{ id: "t1", title: "A", due: "2026-07-16", status: "needsAction" }] });
});

test("list_tasks with show_completed also asks for hidden tasks", async () => {
  const seen = fakeGoogle(() => json({ items: [] }));

  await call(await connect(), "list_tasks", { show_completed: true });
  assert.equal(seen[0]!.url.searchParams.get("showCompleted"), "true");
  assert.equal(seen[0]!.url.searchParams.get("showHidden"), "true");
});

test("list_tasks stops at 300 tasks and says so", async () => {
  let page = 0;
  fakeGoogle(() => {
    page++;
    return json({ items: Array.from({ length: 100 }, (_, i) => ({ id: `${page}-${i}`, title: "x", status: "needsAction" })), nextPageToken: `p${page}` });
  });

  const result = JSON.parse((await call(await connect(), "list_tasks")).text);
  assert.equal(result.tasks.length, 300);
  assert.equal(result.truncated, true);
});

test("list_tasks stops at the Google request budget when pages come back sparse", async () => {
  let page = 0;
  const seen = fakeGoogle(() => {
    page++;
    return json({ items: [{ id: `t${page}`, title: "x", status: "needsAction" }], nextPageToken: `p${page}` });
  });

  const result = JSON.parse((await call(await connect(), "list_tasks")).text);
  assert.equal(result.truncated, true);
  assert.ok(seen.length <= 40, `made ${seen.length} requests`);
});

test("get_task returns one compact task", async () => {
  fakeGoogle(() => json({ id: "t1", title: "A", notes: "n", parent: "p", status: "completed", completed: "2026-07-01T10:00:00.000Z", kind: "tasks#task" }));

  const { text } = await call(await connect(), "get_task", { task_id: "t1", list_id: "L1" });
  assert.deepEqual(JSON.parse(text), { id: "t1", title: "A", notes: "n", status: "completed", completed: "2026-07-01T10:00:00.000Z", parent: "p" });
});

test("create_task sends a date-only due date and a parent for subtasks", async () => {
  const seen = fakeGoogle(() => json({ id: "t1", title: "Pay rent", due: "2026-12-01T00:00:00.000Z", status: "needsAction" }));

  const { text } = await call(await connect(), "create_task", { title: "Pay rent", due_date: "2026-12-01", parent_id: "p1" });
  assert.equal(seen[0]!.method, "POST");
  assert.equal(seen[0]!.url.searchParams.get("parent"), "p1");
  assert.deepEqual(seen[0]!.body, { title: "Pay rent", due: "2026-12-01T00:00:00.000Z" });
  assert.equal(JSON.parse(text).due, "2026-12-01");
});

test("date inputs are checked before anything reaches Google", async () => {
  const seen = fakeGoogle(() => json({}));
  const client = await connect();
  const cases: [string, Record<string, unknown>][] = [
    ["create_task", { title: "x", due_date: "2026-02-30" }],
    ["update_task", { task_id: "t1", due_date: "someday" }],
    ["list_tasks", { due_before: "2026-13-01" }],
    ["list_open_tasks", { due_after: "nope" }],
  ];
  for (const [name, args] of cases) {
    const { text, isError } = await call(client, name, args);
    assert.equal(isError, true, name);
    assert.match(text, /date/i, name);
  }
  assert.equal(seen.length, 0);
});

test("update_task patches only the fields passed, and null clears the due date", async () => {
  const seen = fakeGoogle(() => json({ id: "t1", title: "B", status: "needsAction" }));

  await call(await connect(), "update_task", { task_id: "t1", title: "B", due_date: null });
  assert.equal(seen[0]!.method, "PATCH");
  assert.deepEqual(seen[0]!.body, { title: "B", due: null });
});

test("changes go to the list and task they name, with a date-only due date", async () => {
  const seen = fakeGoogle((req) => (req.method === "DELETE" ? new Response(null, { status: 204 }) : json({ id: "t/1", title: "x", status: "needsAction" })));
  const client = await connect();
  const target = { task_id: "t/1", list_id: "L1" };

  await call(client, "update_task", { ...target, due_date: "2026-08-01" });
  await call(client, "complete_task", target);
  await call(client, "delete_task", target);
  await call(client, "create_task", { title: "x", list_id: "L1" });

  const path = "/tasks/v1/lists/L1/tasks/t%2F1";
  assert.deepEqual(
    seen.map((r) => `${r.method} ${r.url.pathname}`),
    [`PATCH ${path}`, `PATCH ${path}`, `GET ${path}`, `DELETE ${path}`, "POST /tasks/v1/lists/L1/tasks"],
  );
  assert.deepEqual(seen[0]!.body, { due: "2026-08-01T00:00:00.000Z" });
});

test("update_task with nothing to change is an error and calls nothing", async () => {
  const seen = fakeGoogle(() => json({}));

  const { isError } = await call(await connect(), "update_task", { task_id: "t1" });
  assert.equal(isError, true);
  assert.equal(seen.length, 0);
});

test("complete_task marks done, and completed=false reopens and clears the completion time", async () => {
  const seen = fakeGoogle(() => json({ id: "t1", title: "x", status: "completed" }));
  const client = await connect();

  await call(client, "complete_task", { task_id: "t1" });
  await call(client, "complete_task", { task_id: "t1", completed: false });
  assert.deepEqual(seen.map((r) => r.body), [{ status: "completed" }, { status: "needsAction", completed: null }]);
});

test("delete_task reads the task first and returns its title", async () => {
  const seen = fakeGoogle((req) => (req.method === "GET" ? json({ id: "t1", title: "Old task" }) : new Response(null, { status: 204 })));

  const { text } = await call(await connect(), "delete_task", { task_id: "t1" });
  assert.deepEqual(seen.map((r) => r.method), ["GET", "DELETE"]);
  assert.deepEqual(JSON.parse(text), { deleted: { id: "t1", title: "Old task" } });
});

test("delete_task deletes nothing when the task can't be read", async (t) => {
  t.mock.method(console, "warn", () => {});
  const seen = fakeGoogle(() => json({ error: { message: "Not found" } }, 404));

  const { isError } = await call(await connect(), "delete_task", { task_id: "missing" });
  assert.equal(isError, true);
  assert.deepEqual(seen.map((r) => r.method), ["GET"]);
});

test("errors become messages that tell Claude what to do", async (t) => {
  t.mock.method(console, "warn", () => {});
  const cases: [number, string, RegExp][] = [
    [401, JSON.stringify({ error: { message: "Invalid Credentials" } }), /Reconnect the connector/],
    [403, JSON.stringify({ error: { message: "Request had insufficient authentication scopes." } }), /approve all requested permissions/],
    [403, JSON.stringify({ error: { message: "Tasks API has not been used in project 1 before or it is disabled." } }), /isn't enabled/],
    [403, JSON.stringify({ error: { message: "Forbidden" } }), /Permission denied \(403\)/],
    [404, JSON.stringify({ error: { message: "Not found" } }), /list_tasks or list_task_lists/],
    [429, JSON.stringify({ error: { message: "Rate Limit Exceeded" } }), /Try again in a minute/],
    [502, "<html>upstream page</html>", /^Google Tasks returned an error \(502\): HTTP 502\. Try again in a minute\. If this was a change, check with list_tasks or get_task before retrying\.$/],
  ];
  for (const [status, body, expected] of cases) {
    fakeGoogle(() => new Response(body, { status }));
    const { text, isError } = await call(await connect(), "get_task", { task_id: "t1" });
    assert.equal(isError, true, String(status));
    assert.match(text, expected, `${status} ${body}`);
    mock.restoreAll();
    t.mock.method(console, "warn", () => {});
  }
});

test("an unexpected error doesn't leak its message", async (t) => {
  t.mock.method(console, "error", () => {});
  mock.method(globalThis, "fetch", async () => {
    throw new TypeError("internal detail /secret/path");
  });

  const { text, isError } = await call(await connect(), "get_task", { task_id: "t1" });
  assert.equal(isError, true);
  assert.doesNotMatch(text, /secret/);
  assert.match(text, /check with list_tasks or get_task before retrying/);
});

test("list_open_tasks merges every list, sorts by due date, and flags overdue in Lisbon time", async () => {
  fakeGoogle((req) => {
    if (req.url.pathname === LISTS) return json({ items: [{ id: "L1", title: "Home" }, { id: "L2", title: "Work" }] });
    if (req.url.pathname === "/tasks/v1/lists/L1/tasks") {
      return json({
        items: [
          { id: "a", title: "Undated", status: "needsAction" },
          { id: "b", title: "Today", due: "2026-07-16T00:00:00.000Z", status: "needsAction" },
        ],
      });
    }
    return json({ items: [{ id: "c", title: "Yesterday", due: "2026-07-15T00:00:00.000Z", status: "needsAction" }] });
  });
  // 23:30 UTC on 15 July is 00:30 on 16 July in Lisbon (UTC+1 in summer).
  const client = await connect({ now: () => new Date("2026-07-15T23:30:00Z") });

  const result = JSON.parse((await call(client, "list_open_tasks")).text);
  assert.equal(result.today, "2026-07-16");
  assert.deepEqual(
    result.tasks.map((task: { id: string; list_id: string; list_title: string; overdue?: boolean }) => [task.id, task.list_id, task.list_title, task.overdue ?? false]),
    [
      ["c", "L2", "Work", true],
      ["b", "L1", "Home", false],
      ["a", "L1", "Home", false],
    ],
  );
  assert.equal(result.truncated, undefined);
});

test("list_open_tasks passes inclusive due filters and asks only for open tasks", async () => {
  const seen = fakeGoogle((req) => (req.url.pathname === LISTS ? json({ items: [{ id: "L1", title: "Home" }] }) : json({ items: [] })));

  await call(await connect(), "list_open_tasks", { due_after: "2026-07-01", due_before: "2026-07-16" });
  const params = seen[1]!.url.searchParams;
  assert.equal(params.get("showCompleted"), "false");
  assert.equal(params.get("dueMin"), "2026-06-30T12:00:00.000Z");
  assert.equal(params.get("dueMax"), "2026-07-16T12:00:00.000Z");
});

test("due filters give the same tasks whether Google's bounds are inclusive or exclusive", async () => {
  const due = ["2026-06-30", "2026-07-01", "2026-07-16", "2026-07-17"].map((d) => ({ id: d, title: d, due: `${d}T00:00:00.000Z`, status: "needsAction" }));
  for (const inclusive of [true, false]) {
    fakeGoogle((req) => {
      const min = req.url.searchParams.get("dueMin")!;
      const max = req.url.searchParams.get("dueMax")!;
      const items = due.filter((t) => (inclusive ? t.due >= min && t.due <= max : t.due > min && t.due < max));
      return json({ items });
    });
    const { text } = await call(await connect(), "list_tasks", { due_after: "2026-07-01", due_before: "2026-07-16" });
    assert.deepEqual(JSON.parse(text).tasks.map((t: { id: string }) => t.id), ["2026-07-01", "2026-07-16"], `inclusive=${inclusive}`);
    mock.restoreAll();
  }
});

test("list_open_tasks keeps the earliest-due tasks when it has to cut", async () => {
  fakeGoogle((req) => {
    if (req.url.pathname === LISTS) return json({ items: [{ id: "L1", title: "Many" }, { id: "L2", title: "Urgent" }] });
    if (req.url.pathname === "/tasks/v1/lists/L1/tasks") {
      return json({ items: Array.from({ length: 300 }, (_, i) => ({ id: `m${i}`, title: "later", due: "2026-12-01T00:00:00.000Z", status: "needsAction" })) });
    }
    return json({ items: [{ id: "u", title: "urgent", due: "2026-07-01T00:00:00.000Z", status: "needsAction" }] });
  });

  const result = JSON.parse((await call(await connect(), "list_open_tasks")).text);
  assert.equal(result.tasks.length, 300);
  assert.equal(result.tasks[0].id, "u");
  assert.equal(result.truncated, true);
});

test("list_open_tasks stays within the Workers subrequest limit", async () => {
  const seen = fakeGoogle((req) => {
    if (req.url.pathname === LISTS) {
      const page = Number(req.url.searchParams.get("pageToken") ?? "0");
      return json({ items: Array.from({ length: 30 }, (_, i) => ({ id: `L${page}-${i}`, title: "list" })), nextPageToken: String(page + 1) });
    }
    return json({ items: [{ id: `t-${req.url.pathname}`, title: "x", status: "needsAction" }], nextPageToken: "more" });
  });

  const result = JSON.parse((await call(await connect(), "list_open_tasks")).text);
  assert.equal(result.truncated, true);
  // The token refresh is one more request, outside this fake: 40 + 1 stays under 50.
  assert.ok(seen.length <= 40, `made ${seen.length} requests`);
});

/** A client whose token provider always fails with `error`. */
async function connectWithFailingToken(error: Error): Promise<Client> {
  const server = buildServer(new TasksClient(async () => Promise.reject(error)), { timeZone: "Europe/Lisbon", now: () => new Date() });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

test("token refresh failures say what to do", async (t) => {
  t.mock.method(console, "error", () => {});
  const cases: [string, RegExp][] = [
    ["invalid_grant", /Reconnect the connector/],
    ["invalid_client", /OAuth client is misconfigured/],
    ["unauthorized_client", /OAuth client is misconfigured/],
    ["http_503", /temporarily unavailable/],
    ["invalid_response", /temporarily unavailable/],
  ];
  for (const [code, expected] of cases) {
    const client = await connectWithFailingToken(new GoogleAuthError(code, `Google token endpoint returned (${code}).`));
    const { text, isError } = await call(client, "get_task", { task_id: "t1" });
    assert.equal(isError, true, code);
    assert.match(text, expected, code);
  }
});

test("a timed-out call says to check before retrying a change", async () => {
  const timeout = new DOMException("The operation timed out.", "TimeoutError");
  const { text } = await call(await connectWithFailingToken(timeout), "create_task", { title: "x" });
  assert.match(text, /didn't answer within 10 seconds/);
  assert.match(text, /check with list_tasks or get_task before retrying/);
});

test("Google's message is capped, 5xx says to try again, and a rate-limit 403 reads as rate limiting", async (t) => {
  t.mock.method(console, "warn", () => {});
  fakeGoogle(() => json({ error: { message: "x".repeat(5000) } }, 400));
  let { text } = await call(await connect(), "get_task", { task_id: "t1" });
  assert.ok(text.length < 400, `length ${text.length}`);
  mock.restoreAll();

  t.mock.method(console, "warn", () => {});
  fakeGoogle(() => new Response("<html>down</html>", { status: 503 }));
  ({ text } = await call(await connect(), "get_task", { task_id: "t1" }));
  assert.match(text, /Try again in a minute/);
  mock.restoreAll();

  t.mock.method(console, "warn", () => {});
  fakeGoogle(() => json({ error: { message: "Rate Limit Exceeded", errors: [{ reason: "rateLimitExceeded" }] } }, 403));
  ({ text } = await call(await connect(), "get_task", { task_id: "t1" }));
  assert.match(text, /rate limiting/);
});

test("IDs '.' and '..' are refused before they reach the URL", async () => {
  const seen = fakeGoogle(() => json({}));
  const client = await connect();
  for (const args of [{ task_id: "." }, { task_id: ".." }, { task_id: "t1", list_id: ".." }]) {
    const { isError } = await call(client, "get_task", args);
    assert.equal(isError, true, JSON.stringify(args));
  }
  assert.equal((await call(client, "create_task", { title: "x", parent_id: ".." })).isError, true);
  assert.equal(seen.length, 0);
});

test("a title of only spaces is refused", async () => {
  const seen = fakeGoogle(() => json({}));
  const client = await connect();
  assert.equal((await call(client, "create_task", { title: "   " })).isError, true);
  assert.equal((await call(client, "update_task", { task_id: "t1", title: "  " })).isError, true);
  assert.equal(seen.length, 0);
});

test("titles are sent trimmed", async () => {
  const seen = fakeGoogle(() => json({ id: "t1", title: "A", status: "needsAction" }));
  await call(await connect(), "create_task", { title: "  A  " });
  assert.deepEqual(seen[0]!.body, { title: "A" });
});

test("due_after later than due_before is refused", async () => {
  const seen = fakeGoogle(() => json({ items: [] }));
  const { text, isError } = await call(await connect(), "list_tasks", { due_after: "2026-03-30", due_before: "2026-03-28" });
  assert.equal(isError, true);
  assert.match(text, /due_after/);
  assert.equal(seen.length, 0);
});

test("a bad TIME_ZONE gives a configuration error from list_open_tasks", async () => {
  const seen = fakeGoogle(() => json({ items: [] }));
  const { text, isError } = await call(await connect({ timeZone: "Bad/Zone" }), "list_open_tasks");
  assert.equal(isError, true);
  assert.match(text, /TIME_ZONE/);
  assert.equal(seen.length, 0);
});

test("list_tasks sends the page token it was given and no token on the first request", async () => {
  const seen = fakeGoogle((req) =>
    req.url.searchParams.get("pageToken") === "p1"
      ? json({ items: [{ id: "t2", title: "B", status: "needsAction" }] })
      : json({ items: [{ id: "t1", title: "A", status: "needsAction" }], nextPageToken: "p1" }),
  );

  const result = JSON.parse((await call(await connect(), "list_tasks")).text);
  assert.equal(seen.length, 2);
  assert.equal(seen[0]!.url.searchParams.has("pageToken"), false);
  assert.equal(seen[0]!.url.searchParams.has("dueMin"), false);
  assert.equal(seen[1]!.url.searchParams.get("pageToken"), "p1");
  assert.deepEqual(result.tasks.map((task: { id: string }) => task.id), ["t1", "t2"]);
});

test("list_open_tasks sends the page token it was given and no token on the first request", async () => {
  const seen = fakeGoogle((req) => {
    if (req.url.pathname === LISTS) return json({ items: [{ id: "L1", title: "Home" }] });
    return req.url.searchParams.get("pageToken") === "p1"
      ? json({ items: [{ id: "t2", title: "B", status: "needsAction" }] })
      : json({ items: [{ id: "t1", title: "A", status: "needsAction" }], nextPageToken: "p1" });
  });

  const result = JSON.parse((await call(await connect(), "list_open_tasks")).text);
  const taskRequests = seen.filter((req) => req.url.pathname !== LISTS);
  assert.equal(taskRequests.length, 2);
  assert.equal(taskRequests[0]!.url.searchParams.has("pageToken"), false);
  assert.equal(taskRequests[1]!.url.searchParams.get("pageToken"), "p1");
  assert.deepEqual(result.tasks.map((task: { id: string }) => task.id).sort(), ["t1", "t2"]);
});

test("create_task without a parent sends no parent parameter", async () => {
  const seen = fakeGoogle(() => json({ id: "t1", title: "x", status: "needsAction" }));

  await call(await connect(), "create_task", { title: "x" });
  assert.equal(seen[0]!.url.searchParams.has("parent"), false);
  assert.equal(seen[0]!.url.search, "");
});

test("update_task with empty notes sends the empty string to clear them", async () => {
  const seen = fakeGoogle(() => json({ id: "t1", title: "x", status: "needsAction" }));

  await call(await connect(), "update_task", { task_id: "t1", notes: "" });
  assert.deepEqual(seen[0]!.body, { notes: "" });
});

test("list_open_tasks stops paging one list at the request budget", async () => {
  let taskRequests = 0;
  const seen = fakeGoogle((req) => {
    if (req.url.pathname === LISTS) return json({ items: [{ id: "L1", title: "Home" }] });
    taskRequests++;
    // Ends the loop in a broken build, so the test fails instead of hanging.
    return json({ items: [{ id: `t${taskRequests}`, title: "x", status: "needsAction" }], ...(taskRequests < 200 ? { nextPageToken: `p${taskRequests}` } : {}) });
  });

  const result = JSON.parse((await call(await connect(), "list_open_tasks")).text);
  assert.ok(seen.length <= 40, `made ${seen.length} requests`);
  assert.equal(result.truncated, true);
});

test("list_tasks keeps exactly 300 tasks from 250-task pages and stops after the second page", async () => {
  let page = 0;
  const seen = fakeGoogle(() => {
    page++;
    return json({ items: Array.from({ length: 250 }, (_, i) => ({ id: `${page}-${i}`, title: "x", status: "needsAction" })), nextPageToken: `p${page}` });
  });

  const result = JSON.parse((await call(await connect(), "list_tasks")).text);
  assert.equal(result.tasks.length, 300);
  assert.equal(result.truncated, true);
  assert.equal(seen.length, 2);
});

test("list_task_lists says when the lists page without end", async () => {
  let page = 0;
  const seen = fakeGoogle(() => {
    page++;
    // Ends the loop in a broken build, so the test fails instead of hanging.
    return json({ items: [{ id: `L${page}`, title: "list" }], ...(page < 200 ? { nextPageToken: `p${page}` } : {}) });
  });

  const result = JSON.parse((await call(await connect(), "list_task_lists")).text);
  assert.equal(result.truncated, true);
  assert.ok(seen.length <= 40, `made ${seen.length} requests`);
  assert.equal(result.lists.length, seen.length);
});

/** One list whose tasks come back in the order given; the result's task titles in output order. */
async function openTaskTitles(tasks: { title: string; due?: string }[]): Promise<string[]> {
  fakeGoogle((req) =>
    req.url.pathname === LISTS
      ? json({ items: [{ id: "L1", title: "Home" }] })
      : json({ items: tasks.map((task, i) => ({ id: `t${i}`, status: "needsAction", title: task.title, ...(task.due ? { due: `${task.due}T00:00:00.000Z` } : {}) })) }),
  );
  const result = JSON.parse((await call(await connect(), "list_open_tasks")).text);
  mock.restoreAll();
  return result.tasks.map((task: { title: string }) => task.title);
}

test("list_open_tasks sorts tasks with the same due date by title", async () => {
  const due = "2026-08-01";
  const expected = ["Alpha", "Bravo", "Charlie"];
  assert.deepEqual(await openTaskTitles([{ title: "Charlie", due }, { title: "Alpha", due }, { title: "Bravo", due }]), expected);
  assert.deepEqual(await openTaskTitles([{ title: "Bravo", due }, { title: "Charlie", due }, { title: "Alpha", due }]), expected);
});

test("list_open_tasks puts undated tasks last, in the same order whatever the input order", async () => {
  const dated = [{ title: "Dated late", due: "2026-09-01" }, { title: "Dated early", due: "2026-08-01" }];
  const undated = [{ title: "Undated A" }, { title: "Undated B" }, { title: "Undated C" }];
  const expected = ["Dated early", "Dated late", "Undated A", "Undated B", "Undated C"];

  assert.deepEqual(await openTaskTitles([undated[2]!, dated[0]!, undated[0]!, undated[1]!, dated[1]!]), expected);
  assert.deepEqual(await openTaskTitles([dated[1]!, undated[1]!, undated[0]!, dated[0]!, undated[2]!]), expected);
  assert.deepEqual(await openTaskTitles([undated[0]!, undated[1]!, undated[2]!, dated[0]!, dated[1]!]), expected);
});
