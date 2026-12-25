# Setup

About 30 minutes, most in the Google Cloud console. Needs Node 22+, a free Cloudflare account, and a domain in that account for the Worker's hostname. `<your-hostname>` below means that hostname, e.g. `gtasks.example.com`.

```bash
npm install
```

## 1. Google Cloud

1. <https://console.cloud.google.com>: create a project.
2. **APIs & Services → Library:** enable **Google Tasks API**.
3. **Google Auth Platform:**
   - **Branding:** app name without the word "Google" (e.g. "Tasks MCP"), your email as support and developer contact. Links come in step 3.
   - **Audience:** User type **External**.
   - **Data Access:** scopes `openid`, `.../auth/userinfo.email`, `https://www.googleapis.com/auth/tasks`.
4. **Clients → Create client → Web application.** Authorized redirect URIs:
   - `http://localhost:8788/callback` (local)
   - `https://<your-hostname>/callback` (production)
5. Copy the **Client ID** and **Client secret**.

## 2. Cloudflare

```bash
npx wrangler login
npx wrangler kv namespace create OAUTH_KV
```

1. In `wrangler.jsonc`, replace these with your own values. None is secret:
   - `account_id`: `npx wrangler whoami` lists it.
   - `kv_namespaces[0].id`: the `id` printed above.
   - `routes[0].pattern`: your hostname. Its domain must be an active zone in the same account.
2. Secrets:

   ```bash
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   npx wrangler secret put ALLOWED_EMAIL     # your Google account; only it can connect
   npx wrangler secret put SESSION_SECRET    # openssl rand -base64 32
   ```

3. Local run (optional): copy `.dev.vars.example` to `.dev.vars`, fill it, `npm run dev`, then `npm run test:security`. The suite registers clients, so keep `ALLOW_DCR=true` in `.dev.vars`.
4. Deploy:

   ```bash
   npm run deploy
   ```

   Creates the `RegistrationBudget` Durable Object from the `migrations` entry in `wrangler.jsonc`; nothing to set up by hand. Also creates the hostname's DNS record and certificate. The `workers.dev` and preview URLs are off. Check that `https://<your-hostname>/health` returns `ok`.

## 3. Publish the Google app

Do this after the deploy: Google needs live links. In Testing, Google expires refresh tokens after 7 days.

1. **Google Auth Platform → Branding:** no logo (a logo needs Google verification). Fill in:
   - Home page: `https://<your-hostname>/`
   - Privacy policy: `https://<your-hostname>/privacy`
   - Terms of service: `https://<your-hostname>/terms`
   - Authorized domain: your top-level domain, e.g. `example.com`
2. **Audience → Publish app.** Status must show **In production**. No verification needed for personal use.

## 4. Connect Claude

Custom connector URL:

```
https://<your-hostname>/mcp
```

Connect → consent page → **Approve** → Google sign-in. Google warns once that the app is unverified: **Advanced**, then continue. Tick the tasks permission; it is off by default. Set up on claude.ai; the mobile app picks it up.

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Redirect not allowed" | The client's callback URL isn't in `ALLOWED_REDIRECT_URIS`. The page shows it. Add it only if you recognize it, then redeploy. |
| "Not allowed" after Google sign-in | Signed in with an account other than `ALLOWED_EMAIL`. |
| "No refresh token" | Remove the app at <https://myaccount.google.com/permissions>, connect again. |
| "Session expired" | The flow took over 10 minutes, or cookies are blocked. Start again from Claude. |
| "Google Tasks access not granted", or tools say access "wasn't granted" | A checkbox was left unticked on Google's consent screen. Reconnect, allow everything. |
| "API isn't enabled" | Enable the Google Tasks API (step 1.2) in the project that holds the OAuth client. Wait a few minutes. |
| "Access blocked", `Error 403: access_denied` from Google | The Google app is still in Testing. Publish it (step 3). |
| **Publish app** is greyed out | Branding is incomplete (step 3.1). |
| Sign-in expired every ~7 days | The Google app is still in Testing (step 3). |
| `redirect_uri_mismatch` from Google | This environment's `/callback` URL isn't in the Google client's redirect URIs. |
| 429 Too many requests | Rate limit on the OAuth endpoints. Wait a minute. |
| "Something went wrong" (500) | An unexpected error in the sign-in flow, for example a `SESSION_SECRET` under 32 characters. Check the Worker log, then start again from Claude. |
| "Origin not allowed" (403 on `/mcp`) | A browser `Origin` outside `ALLOWED_ORIGINS`. |
| "Invalid request" with "Invalid client_id" | The client ID is not registered. Connect again from Claude. |
| "Invalid request" with "The client's details couldn't be read" | The client's metadata document could not be fetched. Check the Worker log, then start again from Claude. |
| "Invalid request" with "PKCE is required" | The client sent no `code_challenge`. Send `code_challenge` with `code_challenge_method=S256`. |
| 404 from `/register` | DCR is off, the shipped setting. Only a client without Client ID Metadata Document support needs it: set `ALLOW_DCR` to `"true"` and redeploy. |
| 429 `temporarily_unavailable` from `/register` | DCR is on, and the daily registration budget (`REGISTRATIONS_PER_DAY`) is used up. Try after 00:00 UTC. |
| 413 from `/register` | The registration body is over 1 MiB. |
