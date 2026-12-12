# Google Search Console integration

## Read-only permissions

WebScope requests only `https://www.googleapis.com/auth/webmasters.readonly`. This is the read-only Search Console scope; the application does not request the broader read/write `webmasters` scope.

The integration currently supports:
- OAuth authorization-code flow with one-time state and PKCE S256.
- Listing properties available to the authorized Google account.
- Explicit selection of one accessible property per registered website.
- Read-only Search Analytics queries (query, page, country, device or date dimension).
- Explicit "Sync & save report" action that persists a bounded snapshot and sync history in WebScope D1.
- Daily read-only query snapshot scheduled by the Worker Cron Trigger at 01:00 UTC (06:45 Nepal time), processing up to 15 sites per invocation and respecting the same per-site quota.
- Saved-snapshot trend summaries and import of query rows into Keyword Lab with snapshot-linked metrics.
- Daily scheduled read-only query snapshot at 01:00 UTC for connected sites; each scheduled snapshot uses a recent complete reporting window.
- Five-minute per-site sync cooldown, four-sync per-site daily cap and a 1,000-row cap per saved snapshot.
- Saved sync history is retained for 90 days; expired snapshots are pruned when a new sync is requested.
- Indexed-version URL Inspection with a 20-request per-site daily cap and five-minute cooldown for the same URL.
- Refresh-token rotation and AES-GCM encryption of the credential bundle before D1 storage.

## Google Cloud setup

1. Create or select a Google Cloud project.
2. Enable the **Google Search Console API**.
3. Configure the OAuth consent screen and add only the testers who should access the application while it is in testing mode.
4. Create an OAuth client ID of type **Web application**.
5. Add the exact redirect URI configured below to the OAuth client's Authorized redirect URIs.
6. Add the required scopes as prompted during consent: `https://www.googleapis.com/auth/webmasters.readonly`.

The exact redirect URI is:

```text
https://YOUR_API_HOST/api/v1/oauth/google/callback
```

It must match `GOOGLE_REDIRECT_URI` exactly, including scheme, hostname and path. The Google account must already have permission to the Search Console property it will select.

## Cloudflare Worker configuration

Set these non-secret Worker variables:

- `APP_ENV=production`
- `DASHBOARD_ORIGIN=https://YOUR_DASHBOARD_HOST`
- `CF_ACCESS_TEAM_DOMAIN=YOUR_TEAM.cloudflareaccess.com`
- `CF_ACCESS_AUD=YOUR_API_ACCESS_APPLICATION_AUD`
- `GOOGLE_CLIENT_ID=YOUR_WEB_CLIENT_ID`
- `GOOGLE_REDIRECT_URI=https://YOUR_API_HOST/api/v1/oauth/google/callback`

Set these as Cloudflare Worker secrets, never as plain variables or GitHub files:

- `GOOGLE_CLIENT_SECRET`
- `TOKEN_ENCRYPTION_KEY`

Generate a fresh 32-byte key encoded as unpadded base64url:

```sh
openssl rand -base64 32 | tr '+/' '-_' | tr -d '='
```

Configure with Wrangler from the repository root:

```sh
pnpm --filter @webscope/worker exec wrangler secret put GOOGLE_CLIENT_SECRET
pnpm --filter @webscope/worker exec wrangler secret put TOKEN_ENCRYPTION_KEY
```

The API hostname must be protected by a Cloudflare Access application. The callback is intentionally inside the protected API application; the user who started OAuth must still have a valid Access session when Google redirects back.

## Apply the migration

Apply migration 0003 after migrations 0001 and 0002:

```sh
pnpm --filter @webscope/worker exec wrangler d1 migrations apply webscope-ai-db --local
pnpm --filter @webscope/worker exec wrangler d1 migrations apply webscope-ai-db --remote
```

The remote database must already exist and the D1 ID placeholder in `apps/worker/wrangler.toml` must be replaced. Review migration output and take a backup before applying to a database with important records.

## API endpoints

All routes below require a valid Cloudflare Access identity, workspace membership and configured D1. Mutating sync/property actions also require owner/admin/analyst role.

- `POST /api/v1/workspaces/:workspaceId/sites/:siteId/gsc/connect` — begin OAuth.
- `GET /api/v1/oauth/google/callback` — protected OAuth callback.
- `GET /api/v1/workspaces/:workspaceId/sites/:siteId/gsc/properties` — list Google properties related to the registered hostname.
- `POST /api/v1/workspaces/:workspaceId/sites/:siteId/gsc/property` — explicitly select a related, accessible property.
- `POST /api/v1/workspaces/:workspaceId/sites/:siteId/gsc/sync` — fetch and store a bounded report snapshot. JSON body: `{"start_date":"YYYY-MM-DD","end_date":"YYYY-MM-DD","dimension":"query"}`.
- `GET /api/v1/workspaces/:workspaceId/sites/:siteId/gsc/sync-runs` — list recent snapshot metadata.
- `GET /api/v1/workspaces/:workspaceId/sites/:siteId/gsc/trends` — aggregate saved query-row snapshots; not a full-property trend.
- `POST /api/v1/workspaces/:workspaceId/sites/:siteId/keywords/import-from-gsc` — import a completed query snapshot into the site's keyword library.
- `GET /api/v1/workspaces/:workspaceId/sites/:siteId/keywords/performance` — read the snapshot-linked keyword metrics.
- `GET /api/v1/workspaces/:workspaceId/sites/:siteId/gsc/sync-runs/:syncRunId/rows` — reload the saved report rows.
- `POST /api/v1/workspaces/:workspaceId/sites/:siteId/url-inspections` — inspect a URL using Google's indexed-version-only report; JSON body: `{"url":"https://example.com/page","language_code":"en-US"}`.
- `GET /api/v1/workspaces/:workspaceId/sites/:siteId/url-inspections` — list recent inspection records.
- `GET /api/v1/workspaces/:workspaceId/sites/:siteId/gsc/sitemaps` — list the selected property's already submitted sitemap records, processing states, warnings and indexed/submitted URL counts.

## Scheduled sync

The Worker has a daily Cron Trigger at **01:00 UTC (06:45 Nepal time)**. It selects up to 15 connected Search Console integrations per run, prioritizing the sites with the oldest `last_synced_at`. For each site it requests one query-dimension snapshot for the 7-day reporting window ending three calendar days before the run date, saves it to D1, and updates the integration's last-sync time.

Scheduled syncs share the same per-site quota as manual syncs: maximum four sync runs in a rolling 24 hours, with a five-minute cooldown. The cron does not submit sitemaps, request indexing or alter Search Console properties. Google may still report delayed or partial data, so snapshot dates and source should always be visible.

The selected property must match the registered hostname: URL-prefix properties must match exactly; a domain property may cover the registered host or a subdomain. This helps prevent Search Console metrics from being attached to an unrelated website.

## Dashboard flow

1. Sign into the API hostname through Cloudflare Access.
2. Create a workspace and register a website.
3. Choose **Connect Search Console** for that website.
4. Approve the read-only Google consent screen.
5. Return to the dashboard and choose one of the properties Google lists for that account.

The selected property is saved to the WebScope workspace. The registered website itself is never modified.

## Limitations and privacy

- Search Console requires a Google account with permission on each property.
- Search Analytics is not real-time and may contain delayed or partial data. Display the Google reporting date range and last-sync time; do not label it live.
- Tokens are encrypted using AES-GCM before D1 storage. Losing the encryption key makes stored credentials unreadable; keep a protected backup outside GitHub.
- Manual snapshots persist in D1 with start/end dates, dimension, status and row count. Saved snapshots can be reloaded from the dashboard. The API caps a snapshot at 1,000 rows, limits each site to one sync per five minutes, and stops after four sync runs in a rolling 24-hour period. Saved GSC runs older than 90 days are removed when the next sync is requested.
- Scheduled runs are not a guarantee of complete data: the Cron Trigger attempts at most 15 connected sites per invocation, one run/day, subject to token validity, Google quota and WebScope's four-runs-per-site rolling-day cap. The trend endpoint summarizes returned query rows only, not all Google search traffic; overlapping date windows should not be added together.
- Keyword imports preserve snapshot provenance. Query language remains unknown unless independently supplied; the API does not estimate search volume or difficulty.
- Google OAuth consent-screen verification may be required before broad public use. During development, configure permitted test users.
- URL Inspection reads only the indexed version known to Google; it does not run a live URL test and does not request indexing. The API is limited to 20 inspections per site per rolling day and one request per URL every five minutes.
- Sitemap listing is read-only. No sitemap submission/deletion, indexing request, property add/remove, CMS write, or website modification is performed.
