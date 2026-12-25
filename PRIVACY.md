# Privacy

Last updated: 2026-11-26

google-tasks-mcp is a personal tool. It lets Claude read and manage the Google Tasks of one Google account, set in its configuration. No other account can authorize it.

## What it accesses

- The Google account's email address, to check it is the allowed account. It is also stored in the grant (see below), and `/mcp` requires it.
- Google Tasks (scope `https://www.googleapis.com/auth/tasks`), read and changed only when Claude calls a tool.

## What it stores

- In Cloudflare Workers KV, encrypted inside the OAuth grant: the Google refresh token and the email address. Used only to get short-lived access tokens for the Google Tasks API. Grants, codes and tokens name the user with the fixed ID `owner`, never the email.
- Registered MCP clients (name and redirect URIs), as the OAuth library requires.
- Grants stay in KV until they expire or the next sign-in revokes them. Removing the connector in Claude does not delete them. The library's default refresh-token lifetime is 30 days, and this project does not change it.
- In a Durable Object, a count of registrations per day. It holds no personal data.
- During sign-in only, an encrypted cookie in your browser that expires after 10 minutes.

Task contents pass between Google and Claude and are not stored.

## What it shares

Nothing is sold or shared, and there is no analytics. Data moves only between Google's APIs, the Worker and the connected Claude client. Cloudflare keeps standard request logs for the Worker.

## Revoking access

Remove the connector in Claude, and revoke the app at <https://myaccount.google.com/permissions>.
