# Changelog

All notable changes to google-tasks-mcp are documented here.

## [Unreleased]

## [1.0.0] - 2026-12-25

### Added

- Remote MCP server for Google Tasks on Cloudflare Workers, for one Google account set in `ALLOWED_EMAIL`.
- Eight tools: `list_task_lists`, `list_tasks`, `get_task`, `create_task`, `update_task`, `complete_task`, `delete_task` and `list_open_tasks`.
- `list_open_tasks` returns open tasks from every list by due date, and flags overdue ones in the configured time zone.
- OAuth 2.1 sign-in with a consent page and Google sign-in. PKCE S256 is required from every client.
- Clients connect with a Client ID Metadata Document. Dynamic Client Registration is off unless `ALLOW_DCR` is `"true"`, and has a daily cap.
- Exact allowlists for redirect URIs and browser origins, and a rate limit on the OAuth endpoints.
- Public home, privacy and terms pages.
- Setup guide for Google Cloud, Cloudflare and Claude, with troubleshooting.
- Security test suite that runs against a local Worker.
- Contributing guide.

[Unreleased]: https://github.com/s3rgiosan/google-tasks-mcp/compare/1.0.0...HEAD
[1.0.0]: https://github.com/s3rgiosan/google-tasks-mcp/releases/tag/1.0.0
