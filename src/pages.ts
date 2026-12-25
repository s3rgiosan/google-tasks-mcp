/** The public pages: home, privacy policy and terms. */
import { escapeHtml } from "./lib/html.js";

export function homePage(mcpUrl: string): string {
  return (
    `<h1>Google Tasks MCP server</h1>` +
    `<p>A personal tool that lets Claude read and manage the Google Tasks of one Google account. No other account can authorize it.</p>` +
    `<p>Add <code>${escapeHtml(mcpUrl)}</code> as a custom connector in Claude.</p>` +
    `<p><a href="/privacy">Privacy policy</a> · <a href="/terms">Terms of service</a></p>`
  );
}

/** Keep the text the same as PRIVACY.md. */
export const PRIVACY_PAGE = `<h1>Privacy</h1>
<p>Last updated: 2026-11-26</p>
<p>google-tasks-mcp is a personal tool. It lets Claude read and manage the Google Tasks of one Google account, set in its configuration. No other account can authorize it.</p>
<h2>What it accesses</h2>
<ul>
<li>The Google account's email address, to check it is the allowed account. It is also stored in the grant (see below), and <code>/mcp</code> requires it.</li>
<li>Google Tasks (scope <code>https://www.googleapis.com/auth/tasks</code>), read and changed only when Claude calls a tool.</li>
</ul>
<h2>What it stores</h2>
<ul>
<li>In Cloudflare Workers KV, encrypted inside the OAuth grant: the Google refresh token and the email address. Used only to get short-lived access tokens for the Google Tasks API. Grants, codes and tokens name the user with the fixed ID <code>owner</code>, never the email.</li>
<li>Registered MCP clients (name and redirect URIs), as the OAuth library requires.</li>
<li>Grants stay in KV until they expire or the next sign-in revokes them. Removing the connector in Claude does not delete them. The library's default refresh-token lifetime is 30 days, and this project does not change it.</li>
<li>In a Durable Object, a count of registrations per day. It holds no personal data.</li>
<li>During sign-in only, an encrypted cookie in your browser that expires after 10 minutes.</li>
</ul>
<p>Task contents pass between Google and Claude and are not stored.</p>
<h2>What it shares</h2>
<p>Nothing is sold or shared, and there is no analytics. Data moves only between Google's APIs, the Worker and the connected Claude client. Cloudflare keeps standard request logs for the Worker.</p>
<h2>Revoking access</h2>
<p>Remove the connector in Claude, and revoke the app at <a href="https://myaccount.google.com/permissions">https://myaccount.google.com/permissions</a>.</p>`;

export const TERMS_PAGE = `<h1>Terms of service</h1>
<p>Last updated: 2026-12-25</p>
<p>google-tasks-mcp is a personal tool for one Google account, set in its configuration. It is not offered as a service to other people.</p>
<p>It is provided as is, without warranty of any kind. It can change or stop at any time.</p>
<p>Claude can create, change and delete tasks through it. A deleted task cannot be restored by this tool.</p>
<p>The <a href="/privacy">privacy policy</a> describes the data it uses.</p>`;
