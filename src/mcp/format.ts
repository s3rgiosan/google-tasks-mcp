import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { GoogleAuthError } from "../google/oauth.js";
import { GoogleApiError, type Task } from "../google/tasks.js";
import { ConfigError, DateInputError } from "../lib/dates.js";

/** Longest Google message passed on to the caller. */
const MAX_GOOGLE_MESSAGE = 200;

/** The fields Claude needs to read a task and act on it, without the API envelope. */
export function compactTask(task: Task) {
  return {
    id: task.id,
    title: task.title,
    ...(task.notes ? { notes: task.notes } : {}),
    // Google keeps the date only; YYYY-MM-DD can't be mistaken for a time.
    ...(task.due ? { due: task.due.slice(0, 10) } : {}),
    status: task.status,
    ...(task.completed ? { completed: task.completed } : {}),
    ...(task.parent ? { parent: task.parent } : {}),
  };
}

export function ok(data: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

/** An error as a tool result, so Claude can read it and recover. */
export function fail(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

/** Run a tool body and turn any thrown error into a readable tool error. */
export async function run(body: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await body();
  } catch (error) {
    return fail(describeError(error));
  }
}

/** For failures where Google may have applied the change before the error. */
const CHECK_BEFORE_RETRY = "If this was a change, check with list_tasks or get_task before retrying.";

export function describeError(error: unknown): string {
  if (error instanceof DateInputError || error instanceof ConfigError) return error.message;
  if (error instanceof GoogleApiError) return describeApiError(error);
  if (error instanceof GoogleAuthError) return describeAuthError(error);
  if (error instanceof Error && error.name === "TimeoutError") {
    return `Google didn't answer within 10 seconds. ${CHECK_BEFORE_RETRY}`;
  }
  // Anything else stays in the Worker log.
  console.error("Tool failed", error);
  return `Something went wrong talking to Google Tasks. Try again. ${CHECK_BEFORE_RETRY}`;
}

/** A failed token refresh. */
function describeAuthError({ code }: GoogleAuthError): string {
  switch (code) {
    case "invalid_grant":
      return "The saved Google sign-in has expired or was revoked. Reconnect the connector in Claude.";
    case "invalid_client":
    case "unauthorized_client":
      return "The server's Google OAuth client is misconfigured. Tell the server owner.";
    default:
      return "Google sign-in is temporarily unavailable. Try again in a minute.";
  }
}

function describeApiError(error: GoogleApiError): string {
  const { status } = error;
  const message = error.message.length > MAX_GOOGLE_MESSAGE ? `${error.message.slice(0, MAX_GOOGLE_MESSAGE)}…` : error.message;
  if (status >= 500) return `Google Tasks returned an error (${status}): ${message}. Try again in a minute. ${CHECK_BEFORE_RETRY}`;
  switch (status) {
    case 401:
      return `Google rejected the credentials (401). Reconnect the connector in Claude.`;
    case 403:
      if (/insufficient authentication scopes/i.test(message)) {
        return "Google Tasks access wasn't granted. Reconnect the connector in Claude and approve all requested permissions.";
      }
      if (/has not been used|is disabled/i.test(message)) return `The Google Tasks API isn't enabled in the Google Cloud project (403).`;
      if (/rate limit/i.test(message)) return "Google is rate limiting requests (403). Try again in a minute.";
      return `Permission denied (403): ${message}`;
    case 404:
      return `Not found (404): ${message}. Check task_id and list_id with list_tasks or list_task_lists.`;
    case 429:
      return "Google is rate limiting requests (429). Try again in a minute.";
    default:
      return `Google Tasks returned an error (${status}): ${message}`;
  }
}
