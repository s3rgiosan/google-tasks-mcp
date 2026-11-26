/**
 * Google Tasks REST client: https://developers.google.com/workspace/tasks/reference/rest
 */
import { GOOGLE_TIMEOUT_MS, googleFetch, readJson } from "./http.js";

const BASE = "https://tasks.googleapis.com/tasks/v1";

export interface Task {
  id?: string;
  title?: string;
  notes?: string;
  due?: string;
  status?: "needsAction" | "completed";
  completed?: string | null;
  parent?: string;
}

export interface TaskList {
  id?: string;
  title?: string;
}

export interface Page<T> {
  items?: T[];
  nextPageToken?: string;
}

export type TaskQuery = Record<string, string | number | boolean | undefined>;

/** A non-2xx answer from Google Tasks. The message is Google's own, or "HTTP <status>". */
export class GoogleApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "GoogleApiError";
  }
}

export class TasksClient {
  private readonly timeoutMs: number;

  constructor(
    private readonly getAccessToken: () => Promise<string>,
    options: { timeoutMs?: number } = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? GOOGLE_TIMEOUT_MS;
  }

  listTaskLists(pageToken?: string): Promise<Page<TaskList>> {
    return this.request("GET", "/users/@me/lists", { query: { maxResults: 100, pageToken } });
  }

  listTasks(listId: string, query: TaskQuery): Promise<Page<Task>> {
    return this.request("GET", `/lists/${encodeURIComponent(listId)}/tasks`, { query });
  }

  getTask(listId: string, taskId: string): Promise<Task> {
    return this.request("GET", taskPath(listId, taskId));
  }

  insertTask(listId: string, task: Task, parentId?: string): Promise<Task> {
    return this.request("POST", `/lists/${encodeURIComponent(listId)}/tasks`, { body: task, query: { parent: parentId } });
  }

  /** PATCH changes only the fields sent; a null clears one. */
  patchTask(listId: string, taskId: string, changes: Record<string, unknown>): Promise<Task> {
    return this.request("PATCH", taskPath(listId, taskId), { body: changes });
  }

  async deleteTask(listId: string, taskId: string): Promise<void> {
    await this.request("DELETE", taskPath(listId, taskId));
  }

  private async request<T>(method: string, path: string, options: { query?: TaskQuery; body?: unknown } = {}): Promise<T> {
    const url = new URL(BASE + path);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = { Authorization: `Bearer ${await this.getAccessToken()}` };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";

    const response = await googleFetch(
      url,
      { method, headers, ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }) },
      this.timeoutMs,
    );
    const invalid = () => new GoogleApiError(response.status, "Google Tasks returned invalid JSON.");
    if (!response.ok) {
      console.warn(`Google Tasks returned HTTP ${response.status}`);
      throw new GoogleApiError(response.status, await errorMessage(response));
    }
    return (await readJson<T>(response, invalid)) as T;
  }
}

function taskPath(listId: string, taskId: string): string {
  return `/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}`;
}

/** Google's JSON error message, or "HTTP <status>" for any other body. */
async function errorMessage(response: Response): Promise<string> {
  const fallback = `HTTP ${response.status}`;
  try {
    const body = (await response.json()) as { error?: { message?: unknown } };
    const message = body.error?.message;
    return typeof message === "string" && message !== "" ? message : fallback;
  } catch {
    return fallback;
  }
}
