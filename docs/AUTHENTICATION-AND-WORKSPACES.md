# Authentication and workspace API

## Authentication provider

The API delegates sign-in and MFA to **Cloudflare Access**. Every protected `/api/v1/*` route independently verifies the signed `Cf-Access-Jwt-Assertion` JWT against the team's Cloudflare Access JWKS endpoint using the configured issuer and audience. It does not trust an email header or an unverified client-supplied identity.

Configure these Worker variables:

- `CF_ACCESS_TEAM_DOMAIN`: the Access team hostname, for example `example-team.cloudflareaccess.com` (hostname only).
- `CF_ACCESS_AUD`: the Access application's audience tag.
- `DASHBOARD_ORIGIN`: exact dashboard origin, for example `https://app.example.com`.
- `APP_ENV`: set to `production` for production.

For local Wrangler configuration, copy `apps/worker/.dev.vars.example` to `apps/worker/.dev.vars`. For deployment, set non-secret values as Worker variables in the Cloudflare dashboard or Wrangler configuration. Protect both the dashboard hostname and API hostname with Cloudflare Access, configure an identity provider and require MFA where available. The Access application policy should allow only intended users. Never put service tokens or API secrets in the repository. Store sensitive credentials as Worker secrets, not `vars`.

When Access configuration is missing, protected routes return `503` (fail closed). Invalid or missing assertions return `401`. The public health endpoint exposes service health only and does not expose user or workspace data.

## Routes

All routes below except health and API metadata require a valid Access JWT and a configured D1 database.

- `GET /api/v1/me` — identity synchronized from verified Access claims.
- `GET /api/v1/workspaces` — workspaces for the authenticated identity only.
- `POST /api/v1/workspaces` — create workspace and owner membership atomically; JSON body: `{"name":"My workspace"}`.
- `GET /api/v1/workspaces/:workspaceId` — retrieve a workspace only when the caller is a member.
- `GET /api/v1/workspaces/:workspaceId/sites` — list sites only when the caller is a member.
- `POST /api/v1/workspaces/:workspaceId/sites` — register a normalized public hostname; owner/admin/analyst roles only; JSON body: `{"url":"https://example.com","label":"Main site"}`.

A workspace lookup returns `404` to non-members to avoid disclosing whether another tenant's workspace exists. Site registration performs syntax validation only; **it does not fetch the URL**. Duplicate hostnames in one workspace are rejected by the database uniqueness constraint.

## Database

Apply migrations in order:

```sh
pnpm --filter @webscope/worker exec wrangler d1 migrations apply webscope-ai-db --local
pnpm --filter @webscope/worker exec wrangler d1 migrations apply webscope-ai-db --remote
```

Replace the placeholder D1 database ID in `apps/worker/wrangler.toml` before remote deployment. Review the migration plan and take a backup before applying migrations to a non-empty database.

## Security boundaries and remaining work

- Cloudflare Access handles interactive sign-in and session lifecycle; this API validates the JWT at every protected request.
- CORS allows only the configured dashboard origin (or localhost development origins when not in production). Mutating browser requests with a disallowed Origin are rejected.
- Request JSON bodies are limited to 16 KiB.
- No CMS credentials are collected. No website, CMS or customer database writes are performed.
- Workspace membership is checked before each workspace/site read or site registration.
- This milestone does not yet include invitations, role-management endpoints, per-user rate limits, audit logging, or account deletion.
- Site URL validation does not resolve DNS and is not crawler authorization. Before any outbound fetch, implement DNS/IP range checks, redirect revalidation, DNS-rebinding protection, time/size/redirect limits and network egress controls.
- Do not deploy the API as a public production service until Access is configured, the D1 migration is applied, and end-to-end security tests pass.
