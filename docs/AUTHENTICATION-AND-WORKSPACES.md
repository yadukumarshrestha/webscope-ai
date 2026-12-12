# Authentication and workspace API

## Authentication provider

The API delegates sign-in and MFA to **Cloudflare Access**. Every protected `/api/v1/*` route independently verifies the signed `Cf-Access-Jwt-Assertion` JWT against the team's Cloudflare Access JWKS endpoint using the configured issuer and audience. It does not trust an email header or an unverified client-supplied identity.

Configure these Worker variables:

- `CF_ACCESS_TEAM_DOMAIN`: the Access team hostname, for example `example-team.cloudflareaccess.com` (hostname only).
- `CF_ACCESS_AUD`: the Access application's audience tag.
- `DASHBOARD_ORIGIN`: exact dashboard origin, for example `https://app.example.com`.
- `APP_ENV`: set to `production` for production.

For local Wrangler configuration, copy `apps/worker/.dev.vars.example` to `apps/worker/.dev.vars`. For deployment, set non-secret values as Worker variables in Cloudflare. Protect both the Dashboard hostname and API hostname with Cloudflare Access, configure an identity provider and require MFA where available. Never put service tokens or API secrets in the repository. Store sensitive credentials as Worker secrets, not `vars`.

When Access configuration is missing, protected routes return `503` (fail closed). Invalid or missing assertions return `401`. The public health endpoint exposes service health only and does not expose user or workspace data.

## Workspace roles

- **Owner:** administers members, roles, invitations and approvals.
- **Admin:** can invite analysts/viewers, revoke invitations, review approvals and view audit events. Only an owner can invite admins, change roles or remove existing members.
- **Analyst:** can add sites and integrations, create research observations and recommendations, and run permitted evidence tasks.
- **Viewer:** read-only access.

The workspace owner cannot be removed or demoted through the member-management API.

Workspace export is limited to 500 rows per table. The returned JSON includes a `truncated` flag when one or more table limits are reached. OAuth credentials, PKCE state, DNS verification tokens, invitation hashes, Access assertions and provider secrets are never included. The export is a workspace data package; it is not a complete user-account export.

## Routes

All routes below except health and API metadata require a valid Access JWT and configured D1.

- `GET /api/v1/me` — identity synchronized from verified Access claims.
- `GET /api/v1/workspaces` — workspaces for the authenticated identity only.
- `POST /api/v1/workspaces` — create workspace and owner membership atomically; JSON body: `{"name":"My workspace"}`.
- `GET /api/v1/workspaces/:workspaceId` — retrieve a workspace only when the caller is a member.
- `GET /api/v1/workspaces/:workspaceId/sites` — list sites only when the caller is a member.
- `POST /api/v1/workspaces/:workspaceId/sites` — register a normalized public hostname; owner/admin/analyst roles only; JSON body: `{"url":"https://example.com","label":"Main site"}`.

### Invitations and members

- `GET /api/v1/workspaces/:workspaceId/members` — owner/admin member directory and active invitations.
- `POST /api/v1/workspaces/:workspaceId/invitations` — create seven-day single-use invitation. Returns a one-time raw token for the inviter to copy; only its SHA-256 hash is stored.
- `POST /api/v1/invitations/accept` — accept with the signed-in email and token. Email must match the invitation.
- `POST /api/v1/workspaces/:workspaceId/invitations/:invitationId/revoke` — revoke an unused invitation.
- `POST /api/v1/workspaces/:workspaceId/members/:memberUserId/role` — owner-only role change.
- `POST /api/v1/workspaces/:workspaceId/members/:memberUserId/remove` — owner-only member removal.
- `GET /api/v1/workspaces/:workspaceId/audit-events` — owner/admin audit event history (latest 200).
- `GET /api/v1/workspaces/:workspaceId/export.json` — owner/admin workspace JSON export.

WebScope does not send invitation email. The inviter shares the token using a secure channel; the invited person signs in using the exact invited email and accepts it from `/invite/accept`.

### Audit and retention

Workspace mutation events are recorded in `security_audit_events`. D1 triggers reject updates and reject deleting events inside the 365-day retention window. The scheduled maintenance task removes only older events. The Dashboard shows the latest 200 entries.

A workspace lookup returns `404` to non-members to avoid disclosing whether another tenant's workspace exists. Site registration performs syntax validation only; **it does not fetch the URL**. Duplicate hostnames in one workspace are rejected by the database uniqueness constraint.

## Database

Apply migrations in order:

```sh
pnpm --filter @webscope/worker exec wrangler d1 migrations apply webscope-ai-db --local
pnpm --filter @webscope/worker exec wrangler d1 migrations apply webscope-ai-db --remote
```

Replace the placeholder D1 database ID in `apps/worker/wrangler.toml` before remote deployment. Review the migration plan and take a backup before applying migrations to a non-empty database.

## Remaining security work

- Configure Cloudflare Access and test role boundaries with separate real identities.
- Add global per-user/workspace rate limits and stronger abuse monitoring.
- Provide account-level data export/deletion and a full data lifecycle policy. Workspace-level JSON export is implemented for owners/admins.
- Do not deploy the API for public use until Access, D1, Google OAuth secrets and the independent live-crawler security review are complete.
