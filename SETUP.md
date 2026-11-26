# Setup

About 30 minutes, most in the Google Cloud console. Needs Node 20+ and a free Cloudflare account.

```bash
npm install
```

## 1. Google Cloud

1. <https://console.cloud.google.com>: create a project.
2. **APIs & Services → Library:** enable **Google Tasks API**.
3. **Google Auth Platform:**
   - **Branding:** app name without the word "Google" (e.g. "Tasks MCP"), your email as support and developer contact.
   - **Audience:** User type **External**. Add your Gmail as a test user.
   - **Data Access:** scopes `openid`, `.../auth/userinfo.email`, `https://www.googleapis.com/auth/tasks`.
   - **Audience → Publish app** (**In production**). In Testing, Google expires refresh tokens after 7 days. No verification needed for personal use: you click through an "unverified app" warning once.
4. **Clients → Create client → Web application.** Authorized redirect URIs:
   - `http://localhost:8788/callback` (local)
   - `https://gtasks-mcp.<your-subdomain>.workers.dev/callback` (production; add after step 2.4 shows the subdomain)
5. Copy the **Client ID** and **Client secret**.

## 2. Cloudflare

```bash
npx wrangler login
npx wrangler kv namespace create OAUTH_KV
```

1. Put the printed `id` in `wrangler.jsonc` in place of `REPLACE_WITH_YOUR_KV_NAMESPACE_ID`. Not secret.
2. Secrets:

   ```bash
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   npx wrangler secret put ALLOWED_EMAIL     # your Google account; only it can connect
   npx wrangler secret put SESSION_SECRET    # openssl rand -base64 32
   ```

3. Local run (optional): copy `.dev.vars.example` to `.dev.vars`, fill it, `npm run dev`, then `npm run test:security`.
4. Deploy:

   ```bash
   npm run deploy
   ```

   Prints `https://gtasks-mcp.<your-subdomain>.workers.dev`. Check that `/callback` on it is in the Google client's redirect URIs (step 1.4), and that `/health` returns `ok`.

## 3. Connect Claude

Custom connector URL:

```
https://gtasks-mcp.<your-subdomain>.workers.dev/mcp
```

Connect → consent page → **Approve** → Google sign-in. Set up on claude.ai; the mobile app picks it up.

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Redirect not allowed" | The client's callback URL isn't in `ALLOWED_REDIRECT_URIS`. The page shows it. Add it only if you recognize it, then redeploy. |
| "Not allowed" after Google sign-in | Signed in with an account other than `ALLOWED_EMAIL`. |
| "No refresh token" | Remove the app at <https://myaccount.google.com/permissions>, connect again. |
| "Session expired" | The flow took over 10 minutes, or cookies are blocked. Start again from Claude. |
| Tools say access "wasn't granted" | A checkbox was left unticked on Google's consent screen. Reconnect, allow everything. |
| "API isn't enabled" | Enable the Google Tasks API (step 1.2). |
| Sign-in expired every ~7 days | The Google app is still in Testing (step 1.3). |
| `redirect_uri_mismatch` from Google | This environment's `/callback` URL isn't in the Google client's redirect URIs. |
| 429 Too many requests | Rate limit on the OAuth endpoints. Wait a minute. |
| Connecting fails after setting `ALLOW_DCR` to `"false"` | Claude registered through DCR. Set it back to `"true"` and redeploy. |
