# Contributing to google-tasks-mcp

google-tasks-mcp is a Cloudflare Worker in TypeScript. [README.md](README.md) covers the tools, the OAuth flow and the security rules. [SETUP.md](SETUP.md) covers Google Cloud, Cloudflare and deployment.

Scope: one Google account, Google Tasks only. Open an issue before work on a new tool or feature.

## Prerequisites

- Node 22 or later.
- For a real sign-in only: a Google OAuth client, from step 1 of [SETUP.md](SETUP.md).

## Getting started

```bash
npm ci
cp .dev.vars.example .dev.vars   # fill in; never commit it
npm run dev                      # http://localhost:8788
```

The unit tests need no `.dev.vars`: Google is faked. The security suite works with the example values.

To connect a local tool such as MCP Inspector, uncomment the loopback lines in `.dev.vars`.

## Layout

- `src/index.ts`, `src/app.ts`: Worker entry and OAuth provider options.
- `src/guard.ts`: checks that run before the OAuth library sees a request.
- `src/registration-budget.ts`: Durable Object that caps client registrations per day.
- `src/auth/flow.ts`: consent page, Google sign-in and callback.
- `src/pages.ts`: home, privacy and terms pages.
- `src/mcp/`: MCP endpoint, tools and error messages.
- `src/google/`: Google OAuth and Tasks API clients.
- `src/lib/`: cookies, crypto, dates, hosts and HTML helpers.
- `test/`: unit tests, same layout as `src/`.
- `security/`: tests against a running Worker.

## Checks

Run both before a pull request. There is no CI.

```bash
npm run check          # typecheck and unit tests
npm run test:security  # needs npm run dev in another terminal, with ALLOW_DCR=true in .dev.vars
```

Every security run ends rate limited. Wait 60 seconds between runs.

## Rules

- A behaviour change comes with a test that fails without it.
- Tests use made-up data only: no real emails, tokens or task text.
- Error messages and logs carry no tokens, raw Google responses or task text.
- `PRIVACY.md` and the privacy page in `src/pages.ts` have the same text. A test checks it. Update both, and the date.
- A new tool needs the right `readOnlyHint` and `destructiveHint`, and stays under 40 Google requests per call.
- User-facing changes get an entry under `## [Unreleased]` in `CHANGELOG.md`.

## Security issues

Do not open a public issue. Use **Security → Report a vulnerability** on GitHub if it is available, or contact the owner through [s3rgiosan.dev](https://s3rgiosan.dev).

## Release

1. Set the version in `package.json` and `package-lock.json` (`npm version x.y.z --no-git-tag-version`) and in `src/mcp/server.ts`.
2. In `CHANGELOG.md`, move the `## [Unreleased]` entries under `## [x.y.z] - YYYY-MM-DD` and update the links at the bottom.
3. Run the checks.
4. Commit as `Release x.y.z`, tag `x.y.z` with no `v` prefix, and push `main` and the tag.
5. Deploy with `npm run deploy`.
6. Create the GitHub release from the tag, with the changelog entry as notes.
