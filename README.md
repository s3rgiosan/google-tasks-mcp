# google-tasks-mcp

Personal remote MCP server for Google Tasks. Claude reads, adds, completes and deletes your tasks, from claude.ai on web and mobile. Runs on the Cloudflare Workers free plan. Only one Google account, set in `ALLOWED_EMAIL`, can authorize it.

## Get started

1. Deploy to your Cloudflare account and Google Cloud project: [SETUP.md](SETUP.md).
2. In Claude: **Settings → Connectors → Add custom connector**, paste the Worker's `/mcp` URL.
3. Connect, approve, sign in with the `ALLOWED_EMAIL` account.
4. Ask for today's tasks, or to add, complete or delete one.

## Tools

| Tool | What it does |
|---|---|
| `list_task_lists` | Task lists, to find a `list_id` |
| `list_tasks` | One list; open tasks by default; `show_completed`, inclusive `due_after` / `due_before`; max 300 |
| `get_task` | One task |
| `create_task` | `title`, `notes?`, `due_date?` (YYYY-MM-DD), `list_id?`, `parent_id?` (subtask) |
| `update_task` | Title, notes or due date; `due_date: null` removes it |
| `complete_task` | Mark done; `completed: false` reopens |
| `delete_task` | Permanent; reads the task first and returns its title |
| `list_open_tasks` | Open tasks from every list, by due date; inclusive `due_after` / `due_before`; max 300; returns `today` in `TIME_ZONE` and flags `overdue` |

`list_task_lists`, `list_tasks` and `list_open_tasks` return `truncated: true` when the result is cut short. One tool call makes at most 40 Google requests.

Tools default to the main list (`@default`). Due dates are date-only, a Google Tasks limit; anything with a time belongs in Calendar.

## How it works

```
Claude ──MCP (Streamable HTTP, OAuth 2.1)──▶ Worker ──Google access token──▶ Google Tasks API
                                               │
                                               └── Workers KV: encrypted grants, DCR clients
```

- `@cloudflare/workers-oauth-provider` makes the Worker an OAuth 2.1 server: metadata, `/token`, Client ID Metadata Documents, and `/register` (DCR) when `ALLOW_DCR` is on. `/mcp` needs a bearer token.
- `/authorize` shows a consent page. Approve goes to Google; `/callback` checks the verified Google email against `ALLOWED_EMAIL` and that Google Tasks access was granted, revokes earlier grants, and stores the Google refresh token in the grant's encrypted props. The token never reaches Claude.
- Flow state between those steps sits in one sealed cookie (AES-GCM, key from `SESSION_SECRET`), bound to the browser. `/authorize` writes nothing to KV.
- `/mcp` is stateless: each POST serves one JSON-RPC exchange. The Google access token refreshes on the first Google call in the request, so `initialize` and `tools/list` do not refresh. JSON-RPC batches get 400.

## Security

- PKCE S256 required from every client. The library alone requires it only from public clients.
- Redirect URI: exactly Claude's callback URL (`ALLOWED_REDIRECT_URIS`). Loopback only through `.dev.vars`, for local tools.
- `/mcp` refuses a browser `Origin` outside `ALLOWED_ORIGINS`; no `Origin` passes (Claude calls from its servers). Other `/mcp*` paths: 404.
- `/authorize`, `/callback`, `/token`, `/register`: 10 requests a minute per client and path (`AUTH_RATE_LIMITER`). A client is an IPv4 address or an IPv6 /64.
- Google calls: 10 s timeout, redirects refused, so the bearer token never follows one.
- Errors: Google's JSON error message or `HTTP <status>`, never a raw body. Anything unexpected gives a generic message; detail stays in the Worker log.
- The consent page shows the client name, the raw client ID and the full redirect URI.
- HTML pages: escaped output, CSP `default-src 'none'`, `X-Frame-Options: DENY`, `no-store`.

- DCR (`/register`) is on only when `ALLOW_DCR` is `"true"`. Any other value, or none, leaves it off, and `/register` returns 404. `wrangler.jsonc` ships `"false"`: Claude does not need it.
- With DCR on, `/register` refuses a body over 1 MiB with 413, and any redirect URI outside `ALLOWED_REDIRECT_URIS` with 400.
- A Durable Object (`RegistrationBudget`) caps accepted registrations per UTC day at `REGISTRATIONS_PER_DAY` (20). Past the cap, `/register` returns 429 until 00:00 UTC.
- With DCR off, clients use Client ID Metadata Documents. The library fetches them, can cache them for up to 7 days as their `Cache-Control` allows, and does not store them in KV.

Why the cap: each registration is a KV write, and the Free plan allows 1,000 KV writes a day. A registration flood stops at 20 KV writes a day.

## Development

```bash
npm run dev            # local server on :8788 (needs .dev.vars)
npm run check          # typecheck + unit tests
npm run test:security  # against npm run dev, with ALLOW_DCR=true in .dev.vars; wait 60 s between runs
npm run deploy
```

Layout, rules and release steps: [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits

Ideas from [alexanderjoos/google-tasks-mcp-server](https://github.com/alexanderjoos/google-tasks-mcp-server) (MIT): consent page bound to the browser, redirect host allowlist, date handling, error hints. Code written new.

## License

[MIT](LICENSE)
