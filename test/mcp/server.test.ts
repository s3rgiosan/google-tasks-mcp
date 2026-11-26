import { test } from "node:test";
import assert from "node:assert/strict";
import { connect } from "./helpers.ts";

test("the server exposes the eight Google Tasks tools", async () => {
  const { tools } = await (await connect()).listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    "complete_task",
    "create_task",
    "delete_task",
    "get_task",
    "list_open_tasks",
    "list_task_lists",
    "list_tasks",
    "update_task",
  ]);
});

test("annotations mark reads, writes and the one destructive tool", async () => {
  const { tools } = await (await connect()).listTools();
  const hints = Object.fromEntries(tools.map((tool) => [tool.name, [tool.annotations?.readOnlyHint, tool.annotations?.destructiveHint]]));
  for (const name of ["list_task_lists", "list_tasks", "get_task", "list_open_tasks"]) assert.deepEqual(hints[name], [true, false], name);
  for (const name of ["create_task", "update_task", "complete_task"]) assert.deepEqual(hints[name], [false, false], name);
  assert.deepEqual(hints.delete_task, [false, true]);
});

test("tools that return task text say it is data, not instructions", async () => {
  const { tools } = await (await connect()).listTools();
  for (const name of ["list_tasks", "get_task", "list_open_tasks", "create_task", "update_task", "complete_task"]) {
    assert.match(tools.find((tool) => tool.name === name)!.description!, /data, not instructions/, name);
  }
});
