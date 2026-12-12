import { Hono } from "hono";
import { cors } from "hono/cors";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { isRelatedSearchConsoleProperty, isValidGscDate } from "./gsc-utils";
import { extractHtmlPageSignals, extractInternalLinks, isSameHostnamePage } from "./crawl-utils";
import { analyzeHtmlSnapshot, normalizePublicSiteUrl } from "@webscope/core";

type Bindings = {
  DB?: D1Database;
  APP_ENV?: string;
  DASHBOARD_ORIGIN?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REDIRECT_URI?: string;
  TOKEN_ENCRYPTION_KEY?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  BROWSER_RUN_API_TOKEN?: string;
  ENABLE_LIVE_CRAWLER?: string;
};

type AccessIdentity = {
  id: string;
  email: string;
  displayName: string;
};

type Variables = {
  identity: AccessIdentity;
};

type Membership = {
  role: "owner" | "admin" | "analyst" | "viewer";
  workspace_name: string;
};

type WorkspaceSummary = {
  id: string;
  name: string;
  role: Membership["role"];
  created_at: string;
};

type SiteSummary = {
  id: string;
  hostname: string;
  canonical_url: string;
  label: string | null;
  verification_status: "unverified" | "verified";
  created_at: string;
  gsc_status: string | null;
  gsc_property: string | null;
  verification_token: string | null;
  verification_method: string;
  verified_at: string | null;
  last_synced_at: string | null;
};

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function configuredAccessDomain(value?: string): string | null {
  const domain = (value ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, "");
  return /^[a-z0-9-]+\.cloudflareaccess\.com$/.test(domain) ? domain : null;
}

function getJwks(domain: string): ReturnType<typeof createRemoteJWKSet> {
  const existing = jwksCache.get(domain);
  if (existing) return existing;
  const keySet = createRemoteJWKSet(new URL(`https://${domain}/cdn-cgi/access/certs`));
  jwksCache.set(domain, keySet);
  return keySet;
}

function allowedOrigins(env: Bindings): string[] {
  const configured = (env.DASHBOARD_ORIGIN ?? "").trim().replace(/\/$/, "");
  if (configured) return [configured];
  if (env.APP_ENV === "production") return [];
  return ["http://localhost:3000", "http://127.0.0.1:3000"];
}

function getDatabase(c: { env: Bindings }): D1Database | null {
  return c.env.DB ?? null;
}

function validWorkspaceName(value: unknown): value is string {
  return typeof value === "string" && value.trim().length >= 2 && value.trim().length <= 80;
}

async function readJson(c: { req: { header(name: string): string | undefined; raw: Request } }): Promise<Record<string, unknown> | null> {
  const contentType = (c.req.header("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") return null;
  const contentLength = Number(c.req.header("Content-Length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > 16384) return null;

  const reader = c.req.raw.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > 16384) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const body: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

async function writeSecurityAuditEvent(
  db: D1Database,
  workspaceId: string | null,
  actorUserId: string | null,
  action: string,
  resourceType: string,
  resourceId: string | null,
  metadata: Record<string, unknown> = {}
): Promise<void> {
  await db.prepare(
    `INSERT INTO security_audit_events
      (id, workspace_id, actor_user_id, action, resource_type, resource_id, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    crypto.randomUUID(), workspaceId, actorUserId, action.slice(0, 80),
    resourceType.slice(0, 80), resourceId, JSON.stringify(metadata).slice(0, 4000)
  ).run();
}

function normalizeAccountEmail(value: string): string {
  return value.trim().toLowerCase();
}

async function findMembership(db: D1Database, workspaceId: string, userId: string): Promise<Membership | null> {
  return db.prepare(
    `SELECT m.role, w.name AS workspace_name
     FROM workspace_members m
     INNER JOIN workspaces w ON w.id = m.workspace_id
     WHERE m.workspace_id = ? AND m.user_id = ? LIMIT 1`
  ).bind(workspaceId, userId).first<Membership>();
}

app.use("/api/*", cors({
  origin: (origin, c) => origin && allowedOrigins(c.env).includes(origin) ? origin : "",
  allowMethods: ["GET", "POST", "OPTIONS"],
  allowHeaders: ["Content-Type"],
  credentials: true,
  maxAge: 600
}));

type OAuthStateRecord = {
  state_hash: string;
  workspace_id: string;
  site_id: string;
  user_id: string;
  code_verifier_ciphertext: string;
  code_verifier_iv: string;
  expires_at: string;
};

type GscCredentials = {
  access_token: string;
  refresh_token?: string;
  token_type?: string;
};

type GscIntegration = {
  id: string;
  status: string;
  external_account_ref: string | null;
  credentials_ciphertext: string | null;
  credentials_iv: string | null;
  token_expiry_at: string | null;
  scopes: string | null;
};

type GscProperty = {
  siteUrl: string;
  permissionLevel: string;
};

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function getEncryptionKeyMaterial(value?: string): Uint8Array {
  if (!value) throw new Error("Token encryption key is not configured.");
  const bytes = fromBase64Url(value.trim());
  if (bytes.byteLength !== 32) throw new Error("Token encryption key must be a base64url-encoded 32-byte key.");
  return bytes;
}

async function importEncryptionKey(value?: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", getEncryptionKeyMaterial(value), "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function encryptText(plainText: string, keyValue?: string): Promise<{ ciphertext: string; iv: string }> {
  const key = await importEncryptionKey(keyValue);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plainText));
  return { ciphertext: toBase64Url(new Uint8Array(encrypted)), iv: toBase64Url(iv) };
}

async function decryptText(ciphertext: string, iv: string, keyValue?: string): Promise<string> {
  const key = await importEncryptionKey(keyValue);
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64Url(iv) },
    key,
    fromBase64Url(ciphertext)
  );
  return new TextDecoder().decode(decrypted);
}

async function sha256Base64Url(value: string): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}

function randomBase64Url(byteLength = 32): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

function configuredHttpsUrl(value?: string, allowLocalHttp = false): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const localHttp = allowLocalHttp && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    if (url.username || url.password || (url.protocol !== "https:" && !localHttp)) return null;
    return url.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

function dashboardRedirect(c: { env: Bindings; redirect(url: string, status?: 301 | 302 | 303 | 307 | 308): Response }, result: string, siteId?: string, workspaceId?: string): Response {
  const origin = configuredHttpsUrl(c.env.DASHBOARD_ORIGIN, c.env.APP_ENV !== "production");
  if (!origin) return new Response("Dashboard redirect is not configured.", { status: 503 });
  const target = new URL("/", origin);
  target.searchParams.set("gsc", result);
  if (siteId) target.searchParams.set("site", siteId);
  if (workspaceId) target.searchParams.set("workspace", workspaceId);
  return c.redirect(target.toString(), 302);
}

async function loadGscIntegration(db: D1Database, workspaceId: string, siteId: string): Promise<GscIntegration | null> {
  return db.prepare(
    `SELECT id, status, external_account_ref, credentials_ciphertext,
            credentials_iv, token_expiry_at, scopes
     FROM integrations
     WHERE workspace_id = ? AND site_id = ? AND provider = 'google-search-console'
     LIMIT 1`
  ).bind(workspaceId, siteId).first<GscIntegration>();
}

async function getGscAccessToken(
  env: Bindings,
  db: D1Database,
  workspaceId: string,
  siteId: string
): Promise<{ accessToken: string; integration: GscIntegration } | null> {
  const integration = await loadGscIntegration(db, workspaceId, siteId);
  if (!integration?.credentials_ciphertext || !integration.credentials_iv) return null;

  const raw = await decryptText(integration.credentials_ciphertext, integration.credentials_iv, env.TOKEN_ENCRYPTION_KEY);
  const credentials = JSON.parse(raw) as GscCredentials;
  if (Date.parse(integration.token_expiry_at ?? "") > Date.now() + 60_000) {
    return { accessToken: credentials.access_token, integration };
  }
  if (!credentials.refresh_token || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return null;

  const body = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    refresh_token: credentials.refresh_token,
    grant_type: "refresh_token"
  });
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    redirect: "error"
  });
  const refreshed = await response.json() as { access_token?: string; expires_in?: number; token_type?: string };
  if (!response.ok || !refreshed.access_token) return null;

  const nextCredentials: GscCredentials = {
    access_token: refreshed.access_token,
    refresh_token: credentials.refresh_token,
    token_type: refreshed.token_type ?? "Bearer"
  };
  const encrypted = await encryptText(JSON.stringify(nextCredentials), env.TOKEN_ENCRYPTION_KEY);
  const expiry = new Date(Date.now() + Math.max(60, refreshed.expires_in ?? 3600) * 1000).toISOString();
  await db.prepare(
    "UPDATE integrations SET credentials_ciphertext = ?, credentials_iv = ?, token_expiry_at = ?, status = 'connected' WHERE id = ?"
  ).bind(encrypted.ciphertext, encrypted.iv, expiry, integration.id).run();

  return { accessToken: nextCredentials.access_token, integration: { ...integration, credentials_ciphertext: encrypted.ciphertext, credentials_iv: encrypted.iv, token_expiry_at: expiry } };
}

async function hasDnsVerificationRecord(hostname: string, token: string): Promise<boolean | null> {
  try {
    const query = new URL("https://cloudflare-dns.com/dns-query");
    query.searchParams.set("name", `_webscope-verify.${hostname}`);
    query.searchParams.set("type", "TXT");

    const response = await fetch(query.toString(), {
      headers: { Accept: "application/dns-json" },
      redirect: "error"
    });
    if (!response.ok) return null;
    const payload = await response.json() as {
      Status?: number;
      Answer?: Array<{ type?: number; data?: string }>;
    };
    if (payload.Status === 3) return false; // NXDOMAIN: the record is not published.
    if (payload.Status !== 0 || !Array.isArray(payload.Answer)) return null;

    const expected = `webscope-verification=${token}`;
    return payload.Answer.some((answer) => {
      if (answer.type !== 16 || typeof answer.data !== "string") return false;
      // TXT character strings may be quoted or split into adjacent quoted chunks.
      const normalized = answer.data.match(/"([^"]*)"/g)?.map((part) => part.slice(1, -1)).join("") ?? answer.data;
      return normalized === expected;
    });
  } catch {
    return null;
  }
}

async function listGoogleSearchConsoleProperties(accessToken: string): Promise<GscProperty[] | null> {
  const response = await fetch("https://www.googleapis.com/webmasters/v3/sites", {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    redirect: "error"
  });
  const payload = await response.json() as { siteEntry?: GscProperty[] };
  if (!response.ok) return null;
  return Array.isArray(payload.siteEntry) ? payload.siteEntry : [];
}

app.get("/api/health", (c) => c.json({
  ok: true,
  service: "webscope-ai-api",
  environment: c.env.APP_ENV || "development",
  timestamp: new Date().toISOString()
}));

app.get("/api/v1", (c) => c.json({
  name: "WebScope AI API",
  version: "0.2.0",
  status: "workspace-auth-foundation",
  authentication: "cloudflare-access-jwt",
  policy: "read-only"
}));

// Every workspace route is protected. Missing Access configuration fails closed.
app.use("/api/v1/*", async (c, next) => {
  const domain = configuredAccessDomain(c.env.CF_ACCESS_TEAM_DOMAIN);
  const audience = (c.env.CF_ACCESS_AUD ?? "").trim();
  if (!domain || !audience) {
    return c.json({ error: "authentication_not_configured", message: "Cloudflare Access authentication is not configured for this API." }, 503);
  }

  const origin = c.req.header("Origin");
  if (["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method) && origin && !allowedOrigins(c.env).includes(origin)) {
    return c.json({ error: "origin_not_allowed", message: "This request origin is not allowed." }, 403);
  }

  const token = c.req.header("Cf-Access-Jwt-Assertion");
  if (!token || token.length > 16384) {
    return c.json({ error: "unauthorized", message: "A valid Cloudflare Access identity is required." }, 401);
  }

  let payload: JWTPayload;
  try {
    const verified = await jwtVerify(token, getJwks(domain), {
      issuer: `https://${domain}`,
      audience,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "iat", "sub", "email"]
    });
    payload = verified.payload;
  } catch {
    return c.json({ error: "unauthorized", message: "The Cloudflare Access identity could not be verified." }, 401);
  }

  const subject = typeof payload.sub === "string" ? payload.sub : "";
  const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
  if (!subject || !email || email.length > 254 || !email.includes("@")) {
    return c.json({ error: "identity_incomplete", message: "The identity provider did not provide a usable subject and email." }, 403);
  }

  const db = getDatabase(c);
  if (!db) return c.json({ error: "database_not_configured", message: "The workspace database is not configured." }, 503);

  const displayName = typeof payload.name === "string" && payload.name.trim()
    ? payload.name.trim().slice(0, 120)
    : email.split("@")[0];

  try {
    await db.prepare(
      `INSERT INTO users (id, email, display_name)
       VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         email = excluded.email,
         display_name = excluded.display_name,
         updated_at = datetime('now')`
    ).bind(subject, email, displayName).run();
  } catch {
    return c.json({ error: "identity_sync_failed", message: "The account could not be synchronized with the workspace database." }, 409);
  }

  c.set("identity", { id: subject, email, displayName });
  await next();
  c.header("Cache-Control", "no-store");
});


// Workspace governance: owner/admin member directory and one-time email-bound invitations.
app.get("/api/v1/workspaces/:workspaceId/members", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin"].includes(membership.role)) {
    return c.json({ error: "forbidden", message: "Only owners and admins can manage workspace members." }, 403);
  }
  const members = await db.prepare(
    `SELECT u.id AS user_id, u.email, u.display_name, m.role, m.created_at AS joined_at
     FROM workspace_members m
     INNER JOIN users u ON u.id = m.user_id
     WHERE m.workspace_id = ?
     ORDER BY CASE m.role WHEN 'owner' THEN 1 WHEN 'admin' THEN 2 WHEN 'analyst' THEN 3 ELSE 4 END, u.email
     LIMIT 200`
  ).bind(workspaceId).all();
  const invitations = await db.prepare(
    `SELECT id, email_normalized AS email, role, expires_at, accepted_at, revoked_at, created_at
     FROM workspace_invitations
     WHERE workspace_id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > datetime('now')
     ORDER BY created_at DESC LIMIT 100`
  ).bind(workspaceId).all();
  return c.json({ members: members.results ?? [], invitations: invitations.results ?? [] });
});

app.post("/api/v1/workspaces/:workspaceId/invitations", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin"].includes(membership.role)) {
    return c.json({ error: "forbidden", message: "Only owners and admins can invite workspace members." }, 403);
  }
  const body = await readJson(c);
  const email = typeof body?.email === "string" ? normalizeAccountEmail(body.email) : "";
  const role = typeof body?.role === "string" ? body.role : "viewer";
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      !["admin", "analyst", "viewer"].includes(role)) {
    return c.json({ error: "invalid_invitation", message: "Provide a valid email address and a role of admin, analyst or viewer." }, 400);
  }
  if (membership.role === "admin" && role === "admin") {
    return c.json({ error: "role_not_allowed", message: "Admins may invite analysts and viewers; only an owner can invite another admin." }, 403);
  }

  const user = await db.prepare("SELECT id FROM users WHERE lower(email) = ? LIMIT 1")
    .bind(email).first<{ id: string }>();
  if (user) {
    const existing = await findMembership(db, workspaceId, user.id);
    if (existing) return c.json({ error: "already_a_member", message: "This account is already a member of the workspace." }, 409);
  }

  const existingInvite = await db.prepare(
    `SELECT id FROM workspace_invitations
     WHERE workspace_id = ? AND email_normalized = ? AND accepted_at IS NULL
       AND revoked_at IS NULL AND expires_at > datetime('now') LIMIT 1`
  ).bind(workspaceId, email).first<{ id: string }>();
  if (existingInvite) return c.json({ error: "invitation_pending", message: "An active invitation already exists for this email." }, 409);

  const rawToken = randomBase64Url(32);
  const tokenHash = await sha256Base64Url(rawToken);
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString().slice(0, 19).replace("T", " ");
  await db.prepare(
    `INSERT INTO workspace_invitations
      (id, workspace_id, email_normalized, role, token_hash, created_by, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, workspaceId, email, role, tokenHash, identity.id, expiresAt).run();
  await writeSecurityAuditEvent(db, workspaceId, identity.id, "workspace.invitation_created", "workspace_invitation", id, { email, role });
  return c.json({
    invitation: { id, email, role, expires_at: expiresAt },
    invitation_token: rawToken,
    delivery: "manual_copy",
    message: "Copy this one-time token and send it only to the invited email address. WebScope does not send email."
  }, 201);
});

app.post("/api/v1/invitations/accept", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const body = await readJson(c);
  const token = typeof body?.token === "string" ? body.token.trim() : "";
  if (token.length < 20 || token.length > 256) return c.json({ error: "invalid_invitation", message: "Provide the one-time invitation token." }, 400);
  const tokenHash = await sha256Base64Url(token);
  const invitePreview = await db.prepare(
    `SELECT id, workspace_id, role, email_normalized
     FROM workspace_invitations
     WHERE token_hash = ? AND email_normalized = ? AND accepted_at IS NULL
       AND revoked_at IS NULL AND expires_at > datetime('now')
     LIMIT 1`
  ).bind(tokenHash, normalizeAccountEmail(identity.email)).first<{
    id: string; workspace_id: string; role: string; email_normalized: string;
  }>();
  if (!invitePreview) {
    return c.json({ error: "invitation_invalid_or_expired", message: "This invitation is invalid, expired, revoked, already used, or does not match your signed-in email." }, 410);
  }
  const existingMembership = await findMembership(db, invitePreview.workspace_id, identity.id);
  if (existingMembership) {
    return c.json({ error: "already_a_member", message: "This account is already a member of the workspace. The invitation has not been consumed." }, 409);
  }
  const invitation = await db.prepare(
    `UPDATE workspace_invitations SET accepted_at = datetime('now'), accepted_by = ?
     WHERE id = ? AND token_hash = ? AND email_normalized = ?
       AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > datetime('now')
     RETURNING id, workspace_id, role, email_normalized`
  ).bind(identity.id, invitePreview.id, tokenHash, normalizeAccountEmail(identity.email)).first<{
    id: string; workspace_id: string; role: string; email_normalized: string;
  }>();
  if (!invitation) {
    return c.json({ error: "invitation_invalid_or_expired", message: "This invitation was used or changed before it could be accepted. Refresh and try again." }, 410);
  }
  const added = await db.prepare(
    "INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?)"
  ).bind(invitation.workspace_id, identity.id, invitation.role).run();
  if (!added.meta.changes) {
    return c.json({ error: "already_a_member", message: "This account became a member before the invitation could be applied." }, 409);
  }
  await writeSecurityAuditEvent(db, invitation.workspace_id, identity.id, "workspace.invitation_accepted", "workspace_invitation", invitation.id, { role: invitation.role });
  return c.json({ accepted: true, workspace_id: invitation.workspace_id, role: invitation.role });
});

app.post("/api/v1/workspaces/:workspaceId/invitations/:invitationId/revoke", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const invitationId = c.req.param("invitationId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin"].includes(membership.role)) return c.json({ error: "forbidden", message: "Only owners and admins can revoke invitations." }, 403);
  const changed = await db.prepare(
    `UPDATE workspace_invitations SET revoked_at = datetime('now')
     WHERE id = ? AND workspace_id = ? AND accepted_at IS NULL AND revoked_at IS NULL`
  ).bind(invitationId, workspaceId).run();
  if (!changed.meta.changes) return c.json({ error: "not_found_or_used", message: "Active invitation not found." }, 404);
  await writeSecurityAuditEvent(db, workspaceId, identity.id, "workspace.invitation_revoked", "workspace_invitation", invitationId);
  return c.json({ revoked: true });
});

app.post("/api/v1/workspaces/:workspaceId/members/:memberUserId/role", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const memberUserId = c.req.param("memberUserId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (membership.role !== "owner") return c.json({ error: "forbidden", message: "Only the workspace owner can change member roles." }, 403);
  const body = await readJson(c);
  const role = typeof body?.role === "string" ? body.role : "";
  if (!["admin", "analyst", "viewer"].includes(role)) return c.json({ error: "invalid_role", message: "Role must be admin, analyst or viewer." }, 400);
  const target = await db.prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
    .bind(workspaceId, memberUserId).first<{ role: string }>();
  if (!target) return c.json({ error: "member_not_found", message: "Workspace member not found." }, 404);
  if (target.role === "owner") return c.json({ error: "owner_role_protected", message: "The workspace owner role cannot be reassigned through this endpoint." }, 409);
  await db.prepare("UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?")
    .bind(role, workspaceId, memberUserId).run();
  await writeSecurityAuditEvent(db, workspaceId, identity.id, "workspace.member_role_changed", "workspace_member", memberUserId, { from: target.role, to: role });
  return c.json({ member_user_id: memberUserId, role });
});

app.post("/api/v1/workspaces/:workspaceId/members/:memberUserId/remove", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const memberUserId = c.req.param("memberUserId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (membership.role !== "owner") return c.json({ error: "forbidden", message: "Only the workspace owner can remove members." }, 403);
  const target = await db.prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
    .bind(workspaceId, memberUserId).first<{ role: string }>();
  if (!target) return c.json({ error: "member_not_found", message: "Workspace member not found." }, 404);
  if (target.role === "owner") return c.json({ error: "owner_protected", message: "The workspace owner cannot be removed." }, 409);
  await db.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
    .bind(workspaceId, memberUserId).run();
  await writeSecurityAuditEvent(db, workspaceId, identity.id, "workspace.member_removed", "workspace_member", memberUserId, { previous_role: target.role });
  return c.json({ removed: true });
});

app.get("/api/v1/workspaces/:workspaceId/export.json", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin"].includes(membership.role)) {
    return c.json({ error: "forbidden", message: "Only workspace owners and admins can export workspace data." }, 403);
  }

  const workspace = await db.prepare(
    "SELECT id, name, owner_user_id, created_at, updated_at FROM workspaces WHERE id = ? LIMIT 1"
  ).bind(workspaceId).first();
  if (!workspace) return c.json({ error: "not_found", message: "Workspace not found." }, 404);

  let truncated = false;
  const collect = async (statement: D1PreparedStatement): Promise<unknown[]> => {
    const result = await statement.all();
    const rows = result.results ?? [];
    if (rows.length >= 2000) truncated = true;
    return rows;
  };
  const [
    members, sites, integrations, invitations, auditEvents, auditRuns,
    auditPages, auditIssues, auditLinks, gscRuns, gscRows, inspections,
    keywordProjects, keywords, keywordMetrics, competitors, promptSets,
    promptItems, visibilityObservations, recommendations, approvalEvents, agentRuns
  ] = await Promise.all([
    collect(db.prepare(
      `SELECT u.id AS user_id, u.email, u.display_name, m.role, m.created_at AS joined_at
       FROM workspace_members m INNER JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ? ORDER BY m.created_at LIMIT 2000`
    ).bind(workspaceId)),
    collect(db.prepare(
      "SELECT id, hostname, canonical_url, label, verification_status, verification_method, verified_at, created_at FROM sites WHERE workspace_id = ? ORDER BY created_at LIMIT 2000"
    ).bind(workspaceId)),
    collect(db.prepare(
      "SELECT id, site_id, provider, status, external_account_ref, last_synced_at, scopes, created_at FROM integrations WHERE workspace_id = ? ORDER BY created_at LIMIT 2000"
    ).bind(workspaceId)),
    collect(db.prepare(
      "SELECT id, email_normalized, role, created_by, expires_at, accepted_at, accepted_by, revoked_at, created_at FROM workspace_invitations WHERE workspace_id = ? ORDER BY created_at LIMIT 2000"
    ).bind(workspaceId)),
    collect(db.prepare(
      "SELECT id, actor_user_id, action, resource_type, resource_id, metadata_json, created_at FROM security_audit_events WHERE workspace_id = ? ORDER BY created_at LIMIT 2000"
    ).bind(workspaceId)),
    collect(db.prepare(
      "SELECT id, site_id, status, provider, error_code, pages_crawled, issue_count, total_urls, finished_urls, robots_json, provider_seconds_used, page_limit, started_by, started_at, completed_at, created_at, summary_json FROM audit_runs WHERE workspace_id = ? ORDER BY created_at LIMIT 2000"
    ).bind(workspaceId)),
    collect(db.prepare(
      `SELECT p.* FROM audit_pages p INNER JOIN audit_runs r ON r.id = p.audit_run_id
       WHERE r.workspace_id = ? ORDER BY p.fetched_at LIMIT 2000`
    ).bind(workspaceId)),
    collect(db.prepare(
      `SELECT i.* FROM audit_issues i INNER JOIN audit_runs r ON r.id = i.audit_run_id
       WHERE r.workspace_id = ? ORDER BY i.created_at LIMIT 2000`
    ).bind(workspaceId)),
    collect(db.prepare(
      `SELECT l.* FROM audit_links l INNER JOIN audit_runs r ON r.id = l.audit_run_id
       WHERE r.workspace_id = ? ORDER BY l.created_at LIMIT 2000`
    ).bind(workspaceId)),
    collect(db.prepare(
      "SELECT id, site_id, requested_by, property_url, dimension, start_date, end_date, status, row_count, error_code, created_at, completed_at FROM gsc_sync_runs WHERE workspace_id = ? ORDER BY created_at LIMIT 2000"
    ).bind(workspaceId)),
    collect(db.prepare(
      `SELECT p.* FROM gsc_performance_rows p INNER JOIN gsc_sync_runs r ON r.id = p.sync_run_id
       WHERE r.workspace_id = ? ORDER BY p.created_at LIMIT 2000`
    ).bind(workspaceId)),
    collect(db.prepare(
      "SELECT id, site_id, requested_by, property_url, inspection_url, verdict, coverage_state, indexing_state, page_fetch_state, robots_txt_state, last_crawl_time, result_json, error_code, created_at FROM url_inspection_runs WHERE workspace_id = ? ORDER BY created_at LIMIT 2000"
    ).bind(workspaceId)),
    collect(db.prepare(
      "SELECT id, site_id, name, language, created_by, created_at FROM keyword_projects WHERE workspace_id = ? ORDER BY created_at LIMIT 2000"
    ).bind(workspaceId)),
    collect(db.prepare(
      `SELECT ko.* FROM keyword_observations ko INNER JOIN keyword_projects kp ON kp.id = ko.project_id
       WHERE kp.workspace_id = ? ORDER BY ko.collected_at LIMIT 2000`
    ).bind(workspaceId)),
    collect(db.prepare(
      "SELECT id, site_id, keyword_observation_id, sync_run_id, clicks, impressions, ctr, average_position, collected_at FROM keyword_gsc_metrics WHERE workspace_id = ? ORDER BY collected_at LIMIT 2000"
    ).bind(workspaceId)),
    collect(db.prepare(
      "SELECT id, site_id, hostname, canonical_url, label, added_by, created_at FROM competitors WHERE workspace_id = ? ORDER BY created_at LIMIT 2000"
    ).bind(workspaceId)),
    collect(db.prepare(
      "SELECT id, site_id, name, language, locale, created_by, created_at FROM visibility_prompt_sets WHERE workspace_id = ? ORDER BY created_at LIMIT 2000"
    ).bind(workspaceId)),
    collect(db.prepare(
      `SELECT i.* FROM visibility_prompt_items i
       INNER JOIN visibility_prompt_sets p ON p.id = i.prompt_set_id
       WHERE p.workspace_id = ? ORDER BY i.prompt_set_id, i.sort_order LIMIT 2000`
    ).bind(workspaceId)),
    collect(db.prepare(
      "SELECT id, site_id, platform, prompt_text, result_status, answer_excerpt, cited_domains_json, evidence_url, observation_method, sampled_at, checked_by, prompt_set_id, prompt_item_id FROM visibility_observations WHERE workspace_id = ? ORDER BY sampled_at LIMIT 2000"
    ).bind(workspaceId)),
    collect(db.prepare(
      "SELECT id, site_id, source_type, source_id, category, priority, status, title, evidence_json, recommendation, proposed_patch_json, created_by, reviewed_by, reviewed_at, created_at, updated_at FROM recommendations WHERE workspace_id = ? ORDER BY created_at LIMIT 2000"
    ).bind(workspaceId)),
    collect(db.prepare(
      "SELECT id, recommendation_id, actor_user_id, decision, comment, created_at FROM approval_events WHERE workspace_id = ? ORDER BY created_at LIMIT 2000"
    ).bind(workspaceId)),
    collect(db.prepare(
      "SELECT id, site_id, agent_key, status, input_json, output_json, evidence_json, error_code, created_by, started_at, completed_at, created_at FROM agent_runs WHERE workspace_id = ? ORDER BY created_at LIMIT 2000"
    ).bind(workspaceId))
  ]);

  const payload = {
    schema_version: "1.0",
    exported_at: new Date().toISOString(),
    workspace,
    exported_by: identity.email,
    privacy: {
      omitted: [
        "Google OAuth credentials and encrypted token ciphertext/IV",
        "Google OAuth PKCE state records",
        "DNS verification tokens",
        "Invitation token hashes",
        "Cloudflare Access assertions and provider secrets"
      ],
      raw_html: "not stored by the crawl service and therefore not present in this export"
    },
    truncated,
    row_limit_per_table: 2000,
    tables: {
      members, sites, integrations, invitations, audit_events: auditEvents,
      audit_runs: auditRuns, audit_pages: auditPages, audit_issues: auditIssues,
      audit_links: auditLinks, gsc_sync_runs: gscRuns, gsc_performance_rows: gscRows,
      url_inspection_runs: inspections, keyword_projects: keywordProjects,
      keyword_observations: keywords, keyword_gsc_metrics: keywordMetrics,
      competitors, visibility_prompt_sets: promptSets, visibility_prompt_items: promptItems,
      visibility_observations: visibilityObservations, recommendations,
      approval_events: approvalEvents, agent_runs: agentRuns
    }
  };
  await writeSecurityAuditEvent(db, workspaceId, identity.id, "workspace.data_exported", "workspace", workspaceId, { truncated });
  return new Response(JSON.stringify(payload, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": 'attachment; filename="webscope-workspace-export-' + workspaceId + '.json"',
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
});

app.get("/api/v1/workspaces/:workspaceId/audit-events", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin"].includes(membership.role)) return c.json({ error: "forbidden", message: "Only owners and admins can view the security audit trail." }, 403);
  const events = await db.prepare(
    `SELECT e.id, e.actor_user_id, u.email AS actor_email, e.action,
            e.resource_type, e.resource_id, e.metadata_json, e.created_at
     FROM security_audit_events e
     LEFT JOIN users u ON u.id = e.actor_user_id
     WHERE e.workspace_id = ? ORDER BY e.created_at DESC LIMIT 200`
  ).bind(workspaceId).all();
  return c.json({ events: events.results ?? [], immutable: true, retention_days: 365 });
});

app.get("/api/v1/me", (c) => {
  const identity = c.get("identity");
  return c.json({ user: identity });
});

app.get("/api/v1/workspaces", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const result = await db.prepare(
    `SELECT w.id, w.name, m.role, w.created_at
     FROM workspaces w
     INNER JOIN workspace_members m ON m.workspace_id = w.id
     WHERE m.user_id = ?
     ORDER BY w.created_at DESC`
  ).bind(identity.id).all<WorkspaceSummary>();
  return c.json({ workspaces: result.results ?? [] });
});

app.post("/api/v1/workspaces", async (c) => {
  const body = await readJson(c);
  if (!body || !validWorkspaceName(body.name)) {
    return c.json({ error: "invalid_workspace_name", message: "Workspace name must contain 2–80 characters." }, 400);
  }

  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = crypto.randomUUID();
  const name = body.name.trim();

  await db.batch([
    db.prepare("INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)").bind(workspaceId, name, identity.id),
    db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, 'owner')").bind(workspaceId, identity.id)
  ]);

  return c.json({
    workspace: { id: workspaceId, name, role: "owner" as const }
  }, 201);
});

app.get("/api/v1/workspaces/:workspaceId", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  return c.json({ workspace: { id: workspaceId, name: membership.workspace_name, role: membership.role } });
});

app.get("/api/v1/workspaces/:workspaceId/sites", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);

  const sites = await db.prepare(
    `SELECT s.id, s.hostname, s.canonical_url, s.label, s.verification_status, s.created_at,
            s.verification_method, s.verified_at,
            CASE WHEN ? = 'viewer' THEN NULL ELSE s.verification_token END AS verification_token,
            i.status AS gsc_status, i.external_account_ref AS gsc_property, i.last_synced_at
     FROM sites s
     LEFT JOIN integrations i
       ON i.site_id = s.id AND i.workspace_id = s.workspace_id
      AND i.provider = 'google-search-console'
     WHERE s.workspace_id = ?
     ORDER BY s.created_at DESC`
  ).bind(membership.role, workspaceId).all<SiteSummary>();
  return c.json({ sites: sites.results ?? [] });
});

app.post("/api/v1/workspaces/:workspaceId/sites", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin", "analyst"].includes(membership.role)) {
    return c.json({ error: "forbidden", message: "Your workspace role cannot register websites." }, 403);
  }

  const body = await readJson(c);
  if (!body || typeof body.url !== "string" || body.url.length > 2048) {
    return c.json({ error: "invalid_site_url", message: "Provide a website URL up to 2,048 characters." }, 400);
  }

  let canonicalUrl: string;
  try {
    // This is syntax validation only. It does not authorize outbound network access.
    const url = new URL(body.url.includes("://") ? body.url : `https://${body.url}`);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        (url.port && !["80", "443"].includes(url.port))) {
      throw new Error("unsupported URL");
    }
    const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
    if (!hostname || hostname.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) ||
        !hostname.includes(".") || hostname === "localhost" || hostname.endsWith(".localhost") ||
        hostname.endsWith(".local") || hostname.endsWith(".internal") ||
        hostname.endsWith(".test") || hostname.endsWith(".example") ||
        hostname.endsWith(".invalid") || hostname.endsWith(".onion")) {
      throw new Error("non-public host");
    }
    url.hostname = hostname;
    url.pathname = "/";
    url.search = "";
    url.hash = "";
    canonicalUrl = url.origin;
  } catch {
    return c.json({ error: "invalid_site_url", message: "Use a valid public hostname with HTTP or HTTPS; credentials, IP literals and local hostnames are not accepted." }, 400);
  }

  const hostname = new URL(canonicalUrl).hostname;
  const label = typeof body.label === "string" ? body.label.trim().slice(0, 80) || null : null;
  const siteId = crypto.randomUUID();
  const verificationToken = randomBase64Url(24);
  try {
    await db.prepare(
      "INSERT INTO sites (id, workspace_id, hostname, canonical_url, label, verification_token, verification_method) VALUES (?, ?, ?, ?, ?, ?, 'dns_txt')"
    ).bind(siteId, workspaceId, hostname, canonicalUrl, label, verificationToken).run();
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed: sites.workspace_id, sites.hostname")) {
      return c.json({ error: "site_already_registered", message: "This hostname is already registered in the workspace." }, 409);
    }
    throw error;
  }

  await writeSecurityAuditEvent(db, workspaceId, identity.id, "site.registered", "site", siteId, { hostname });
  return c.json({
    site: { id: siteId, hostname, canonical_url: canonicalUrl, label, verification_status: "unverified", verification_token: verificationToken, verification_method: "dns_txt", verified_at: null, gsc_status: null, gsc_property: null, last_synced_at: null }
  }, 201);
});



// Regenerate a DNS verification challenge for older site records that predate this feature.
app.post("/api/v1/workspaces/:workspaceId/sites/:siteId/verification-token", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin"].includes(membership.role)) {
    return c.json({ error: "forbidden", message: "Only workspace owners and admins can generate verification challenges." }, 403);
  }

  const existingSite = await db.prepare(
    "SELECT verification_status FROM sites WHERE id = ? AND workspace_id = ? LIMIT 1"
  ).bind(siteId, workspaceId).first<{ verification_status: string }>();
  if (!existingSite) return c.json({ error: "not_found", message: "Website not found." }, 404);
  if (existingSite.verification_status === "verified") {
    return c.json({ error: "site_already_verified", message: "This website is already verified. No new challenge is needed." }, 409);
  }

  const token = randomBase64Url(24);
  const updated = await db.prepare(
    `UPDATE sites SET verification_token = ?, verification_method = 'dns_txt',
       verified_at = NULL, verification_last_checked_at = NULL
     WHERE id = ? AND workspace_id = ? AND verification_status = 'unverified'`
  ).bind(token, siteId, workspaceId).run();
  if (!updated.meta.changes) return c.json({ error: "verification_conflict", message: "The website verification status changed. Refresh and try again." }, 409);

  const site = await db.prepare("SELECT hostname FROM sites WHERE id = ? AND workspace_id = ?")
    .bind(siteId, workspaceId).first<{ hostname: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);
  await writeSecurityAuditEvent(db, workspaceId, identity.id, "site.verification_challenge_created", "site", siteId, { hostname: site.hostname });
  return c.json({
    verification_method: "dns_txt",
    verification_token: token,
    record_name: `_webscope-verify.${site.hostname}`,
    record_value: `webscope-verification=${token}`
  });
});

// Site ownership is verified through a DNS TXT challenge. This endpoint only
// queries Cloudflare's fixed DNS-over-HTTPS resolver; it never fetches the website.
app.post("/api/v1/workspaces/:workspaceId/sites/:siteId/verify", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin", "analyst"].includes(membership.role)) {
    return c.json({ error: "forbidden", message: "Your workspace role cannot verify websites." }, 403);
  }

  const candidate = await db.prepare(
    `UPDATE sites
     SET verification_last_checked_at = datetime('now')
     WHERE id = ? AND workspace_id = ? AND verification_status = 'unverified'
       AND (verification_last_checked_at IS NULL OR verification_last_checked_at <= datetime('now', '-1 minute'))
     RETURNING hostname, verification_token`
  ).bind(siteId, workspaceId).first<{ hostname: string; verification_token: string | null }>();

  if (!candidate) {
    const current = await db.prepare(
      "SELECT verification_status, verified_at FROM sites WHERE id = ? AND workspace_id = ? LIMIT 1"
    ).bind(siteId, workspaceId).first<{ verification_status: string; verified_at: string | null }>();
    if (!current) return c.json({ error: "not_found", message: "Website not found." }, 404);
    if (current.verification_status === "verified") return c.json({ verified: true, verified_at: current.verified_at });
    return c.json({ error: "verification_rate_limited", message: "Try another DNS check after one minute." }, 429);
  }

  if (!candidate.verification_token) {
    return c.json({ error: "verification_unavailable", message: "This website does not have a verification token. Contact the workspace owner." }, 409);
  }

  const matched = await hasDnsVerificationRecord(candidate.hostname, candidate.verification_token);
  if (matched === null) {
    return c.json({ error: "dns_lookup_failed", message: "The public DNS verification lookup could not be completed. Try again later." }, 502);
  }

  if (!matched) {
    return c.json({
      verified: false,
      record_name: `_webscope-verify.${candidate.hostname}`,
      record_value: `webscope-verification=${candidate.verification_token}`,
      message: "The DNS TXT record was not found yet. Add the exact record and retry after DNS has propagated."
    });
  }

  const update = await db.prepare(
    `UPDATE sites SET verification_status = 'verified', verified_at = datetime('now')
     WHERE id = ? AND workspace_id = ? AND verification_token = ? AND verification_status = 'unverified'`
  ).bind(siteId, workspaceId, candidate.verification_token).run();

  if (!update.success) return c.json({ error: "verification_save_failed", message: "The DNS record matched but the verification status could not be saved." }, 500);
  if (!update.meta.changes) return c.json({ error: "verification_conflict", message: "The verification token changed while DNS was being checked. Refresh and try again." }, 409);
  await writeSecurityAuditEvent(db, workspaceId, identity.id, "site.ownership_verified", "site", siteId, { method: "dns_txt" });
  return c.json({ verified: true, verified_at: new Date().toISOString(), method: "dns_txt" });
});

// Google Search Console OAuth initiation. Only the read-only Search Console scope is requested.
app.post("/api/v1/workspaces/:workspaceId/sites/:siteId/gsc/connect", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin", "analyst"].includes(membership.role)) {
    return c.json({ error: "forbidden", message: "Your workspace role cannot connect integrations." }, 403);
  }

  const site = await db.prepare("SELECT id FROM sites WHERE id = ? AND workspace_id = ? LIMIT 1")
    .bind(siteId, workspaceId).first<{ id: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found in this workspace." }, 404);

  const redirectUri = configuredHttpsUrl(c.env.GOOGLE_REDIRECT_URI, c.env.APP_ENV !== "production");
  if (!c.env.GOOGLE_CLIENT_ID || !c.env.GOOGLE_CLIENT_SECRET || !redirectUri || !c.env.TOKEN_ENCRYPTION_KEY) {
    return c.json({ error: "gsc_not_configured", message: "Google OAuth credentials, redirect URI and token encryption key must be configured." }, 503);
  }

  let keyIsValid = false;
  try { getEncryptionKeyMaterial(c.env.TOKEN_ENCRYPTION_KEY); keyIsValid = true; } catch { /* fail closed below */ }
  if (!keyIsValid) return c.json({ error: "gsc_encryption_not_configured", message: "The token encryption key must decode to exactly 32 bytes." }, 503);

  await db.prepare(
    "DELETE FROM oauth_states WHERE expires_at < datetime('now', '-1 day') OR consumed_at < datetime('now', '-1 day')"
  ).run();

  const state = randomBase64Url();
  const stateHash = await sha256Base64Url(state);
  const verifier = randomBase64Url(48);
  const challenge = await sha256Base64Url(verifier);
  const encryptedVerifier = await encryptText(verifier, c.env.TOKEN_ENCRYPTION_KEY);
  // Use SQLite's datetime text format so the SQL expiry comparison is chronological.
  const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString().slice(0, 19).replace("T", " ");

  await db.prepare(
    `INSERT INTO oauth_states
      (state_hash, workspace_id, site_id, user_id, code_verifier_ciphertext, code_verifier_iv, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(stateHash, workspaceId, siteId, identity.id, encryptedVerifier.ciphertext, encryptedVerifier.iv, expiresAt).run();

  const authorization = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authorization.searchParams.set("client_id", c.env.GOOGLE_CLIENT_ID);
  authorization.searchParams.set("redirect_uri", redirectUri);
  authorization.searchParams.set("response_type", "code");
  authorization.searchParams.set("scope", "https://www.googleapis.com/auth/webmasters.readonly");
  authorization.searchParams.set("access_type", "offline");
  authorization.searchParams.set("include_granted_scopes", "true");
  authorization.searchParams.set("prompt", "consent");
  authorization.searchParams.set("state", state);
  authorization.searchParams.set("code_challenge", challenge);
  authorization.searchParams.set("code_challenge_method", "S256");

  return c.json({ authorization_url: authorization.toString(), expires_in_seconds: 600 });
});

// OAuth callback remains behind Cloudflare Access. It requires the same verified user
// who initiated the flow and consumes the one-time state before exchanging the code.
app.get("/api/v1/oauth/google/callback", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const state = c.req.query("state") ?? "";
  if (!state || state.length > 256) return dashboardRedirect(c, "error");

  const stateHash = await sha256Base64Url(state);
  const pending = await db.prepare(
    `UPDATE oauth_states SET consumed_at = datetime('now')
     WHERE state_hash = ? AND user_id = ? AND consumed_at IS NULL AND expires_at > datetime('now')
     RETURNING state_hash, workspace_id, site_id, user_id,
               code_verifier_ciphertext, code_verifier_iv, expires_at`
  ).bind(stateHash, identity.id).first<OAuthStateRecord>();

  if (!pending) return dashboardRedirect(c, "expired");
  const siteId = pending.site_id;
  const providerError = c.req.query("error");
  const code = c.req.query("code") ?? "";
  if (providerError || !code || code.length > 4096) return dashboardRedirect(c, "denied", siteId, pending.workspace_id);

  const membership = await findMembership(db, pending.workspace_id, identity.id);
  if (!membership || !["owner", "admin", "analyst"].includes(membership.role)) {
    return dashboardRedirect(c, "forbidden", siteId, pending.workspace_id);
  }
  const site = await db.prepare("SELECT id FROM sites WHERE id = ? AND workspace_id = ? LIMIT 1")
    .bind(siteId, pending.workspace_id).first<{ id: string }>();
  if (!site) return dashboardRedirect(c, "site_missing", siteId, pending.workspace_id);

  const redirectUri = configuredHttpsUrl(c.env.GOOGLE_REDIRECT_URI, c.env.APP_ENV !== "production");
  if (!redirectUri || !c.env.GOOGLE_CLIENT_ID || !c.env.GOOGLE_CLIENT_SECRET || !c.env.TOKEN_ENCRYPTION_KEY) {
    return dashboardRedirect(c, "not_configured", siteId, pending.workspace_id);
  }

  try {
    const verifier = await decryptText(pending.code_verifier_ciphertext, pending.code_verifier_iv, c.env.TOKEN_ENCRYPTION_KEY);
    const tokenBody = new URLSearchParams({
      code,
      client_id: c.env.GOOGLE_CLIENT_ID,
      client_secret: c.env.GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      code_verifier: verifier
    });
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: tokenBody,
      redirect: "error"
    });
    const tokenData = await tokenResponse.json() as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      token_type?: string;
      scope?: string;
    };
    if (!tokenResponse.ok || !tokenData.access_token) return dashboardRedirect(c, "token_exchange_failed", siteId, pending.workspace_id);
    const requiredScope = "https://www.googleapis.com/auth/webmasters.readonly";
    if (tokenData.scope && !tokenData.scope.split(/\s+/).includes(requiredScope)) {
      return dashboardRedirect(c, "scope_missing", siteId, pending.workspace_id);
    }

    const existing = await loadGscIntegration(db, pending.workspace_id, siteId);
    let previousRefreshToken: string | undefined;
    if (existing?.credentials_ciphertext && existing.credentials_iv) {
      try {
        const prior = JSON.parse(await decryptText(existing.credentials_ciphertext, existing.credentials_iv, c.env.TOKEN_ENCRYPTION_KEY)) as GscCredentials;
        previousRefreshToken = prior.refresh_token;
      } catch { /* replace with the newly issued token set */ }
    }

    const credentials: GscCredentials = {
      access_token: tokenData.access_token,
      refresh_token: tokenData.refresh_token ?? previousRefreshToken,
      token_type: tokenData.token_type ?? "Bearer"
    };
    const encrypted = await encryptText(JSON.stringify(credentials), c.env.TOKEN_ENCRYPTION_KEY);
    const expiry = new Date(Date.now() + Math.max(60, tokenData.expires_in ?? 3600) * 1000).toISOString();
    const scopes = tokenData.scope ?? "https://www.googleapis.com/auth/webmasters.readonly";
    await db.prepare(
      `INSERT INTO integrations
        (id, workspace_id, site_id, provider, status, credentials_ciphertext, credentials_iv, token_expiry_at, scopes)
       VALUES (?, ?, ?, 'google-search-console', 'connected', ?, ?, ?, ?)
       ON CONFLICT(workspace_id, site_id, provider) DO UPDATE SET
         status = 'connected',
         credentials_ciphertext = excluded.credentials_ciphertext,
         credentials_iv = excluded.credentials_iv,
         token_expiry_at = excluded.token_expiry_at,
         scopes = excluded.scopes,
         external_account_ref = NULL,
         last_synced_at = NULL`
    ).bind(crypto.randomUUID(), pending.workspace_id, siteId, encrypted.ciphertext, encrypted.iv, expiry, scopes).run();

    return dashboardRedirect(c, "connected", siteId, pending.workspace_id);
  } catch {
    return dashboardRedirect(c, "callback_failed", siteId, pending.workspace_id);
  }
});

// Enumerate only the Search Console properties Google grants to the connected account.
app.get("/api/v1/workspaces/:workspaceId/sites/:siteId/gsc/properties", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  const site = await db.prepare("SELECT id, hostname FROM sites WHERE id = ? AND workspace_id = ? LIMIT 1")
    .bind(siteId, workspaceId).first<{ id: string; hostname: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);

  const token = await getGscAccessToken(c.env, db, workspaceId, siteId);
  if (!token) return c.json({ error: "gsc_reconnect_required", message: "Connect or re-authorize the Google Search Console account." }, 409);
  const properties = await listGoogleSearchConsoleProperties(token.accessToken);
  if (!properties) return c.json({ error: "gsc_provider_error", message: "Google Search Console properties could not be loaded." }, 502);
  return c.json({
    properties: properties.filter((property) => isRelatedSearchConsoleProperty(site.hostname, property.siteUrl)).map((property) => ({
      site_url: property.siteUrl,
      permission_level: property.permissionLevel
    })),
    selected_property: token.integration.external_account_ref
  });
});

// Store a property only after checking it against Google's live read-only property list.
app.post("/api/v1/workspaces/:workspaceId/sites/:siteId/gsc/property", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin", "analyst"].includes(membership.role)) {
    return c.json({ error: "forbidden", message: "Your workspace role cannot change integrations." }, 403);
  }
  const body = await readJson(c);
  if (!body || typeof body.site_url !== "string" || body.site_url.length > 2048) {
    return c.json({ error: "invalid_property", message: "Choose a Search Console property from the available list." }, 400);
  }
  const site = await db.prepare("SELECT id, hostname FROM sites WHERE id = ? AND workspace_id = ? LIMIT 1")
    .bind(siteId, workspaceId).first<{ id: string; hostname: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);

  const token = await getGscAccessToken(c.env, db, workspaceId, siteId);
  if (!token) return c.json({ error: "gsc_reconnect_required", message: "Connect or re-authorize the Google Search Console account." }, 409);
  const properties = await listGoogleSearchConsoleProperties(token.accessToken);
  const selected = properties?.find((property) =>
    property.siteUrl === body.site_url && isRelatedSearchConsoleProperty(site.hostname, property.siteUrl)
  );
  if (!selected) return c.json({ error: "property_not_accessible", message: "Choose an accessible Google Search Console property that matches this registered website." }, 403);

  await db.prepare(
    "UPDATE integrations SET external_account_ref = ?, status = 'connected' WHERE id = ?"
  ).bind(selected.siteUrl, token.integration.id).run();
  await writeSecurityAuditEvent(db, workspaceId, identity.id, "gsc.property_selected", "site", siteId, { property: selected.siteUrl });
  return c.json({ selected_property: selected.siteUrl, permission_level: selected.permissionLevel });
});

type GscSyncRow = {
  keys?: string[];
  clicks?: number;
  impressions?: number;
  ctr?: number;
  position?: number;
};

// A sync stores a bounded point-in-time snapshot inside WebScope's own D1 database.
// It only reads the selected property from Google Search Console.
app.post("/api/v1/workspaces/:workspaceId/sites/:siteId/gsc/sync", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin", "analyst"].includes(membership.role)) {
    return c.json({ error: "forbidden", message: "Your workspace role cannot sync Search Console data." }, 403);
  }

  const body = await readJson(c);
  const startDate = typeof body?.start_date === "string" ? body.start_date : "";
  const endDate = typeof body?.end_date === "string" ? body.end_date : "";
  const dimension = typeof body?.dimension === "string" ? body.dimension : "query";
  const allowedDimensions = ["query", "page", "country", "device", "date"];
  const latestLikelyCompleteDate = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const oldestAllowedDate = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  if (!isValidGscDate(startDate) || !isValidGscDate(endDate) ||
      startDate > endDate || startDate < oldestAllowedDate ||
      endDate > latestLikelyCompleteDate || !allowedDimensions.includes(dimension)) {
    return c.json({
      error: "invalid_sync_range",
      message: "Choose a real calendar date range within the last 90 days and ending at least three days ago."
    }, 400);
  }

  const site = await db.prepare("SELECT id FROM sites WHERE id = ? AND workspace_id = ? LIMIT 1")
    .bind(siteId, workspaceId).first<{ id: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);

  const token = await getGscAccessToken(c.env, db, workspaceId, siteId);
  if (!token) return c.json({ error: "gsc_reconnect_required", message: "Connect or re-authorize the Google Search Console account." }, 409);
  const propertyUrl = token.integration.external_account_ref;
  if (!propertyUrl) {
    return c.json({ error: "gsc_property_not_selected", message: "Select a Search Console property before syncing performance data." }, 409);
  }

  // Keep the per-site snapshot history bounded to 90 days.
  await db.prepare(
    "DELETE FROM gsc_sync_runs WHERE site_id = ? AND created_at < datetime('now', '-90 days')"
  ).bind(siteId).run();

  const syncRunId = crypto.randomUUID();
  // Reserve the run atomically so concurrent requests cannot bypass per-site quotas.
  const insertedRun = await db.prepare(
    `INSERT INTO gsc_sync_runs
      (id, workspace_id, site_id, requested_by, property_url, dimension, start_date, end_date, status)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'running'
     WHERE NOT EXISTS (
       SELECT 1 FROM gsc_sync_runs
       WHERE site_id = ? AND created_at >= datetime('now', '-5 minutes')
     )
     AND (
       SELECT COUNT(*) FROM gsc_sync_runs
       WHERE site_id = ? AND created_at >= datetime('now', '-1 day')
     ) < 4
     RETURNING id`
  ).bind(
    syncRunId, workspaceId, siteId, identity.id, propertyUrl, dimension, startDate, endDate,
    siteId, siteId
  ).first<{ id: string }>();

  if (!insertedRun) {
    return c.json({
      error: "gsc_sync_rate_limited",
      message: "This website has reached its sync cooldown or daily limit. Try again later."
    }, 429);
  }

  try {
    const endpoint = new URL(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(propertyUrl)}/searchAnalytics/query`);
    const providerResponse = await fetch(endpoint.toString(), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        startDate,
        endDate,
        dimensions: [dimension],
        rowLimit: 1000
      }),
      redirect: "error"
    });

    if (!providerResponse.ok) {
      await db.prepare(
        "UPDATE gsc_sync_runs SET status = 'failed', error_code = 'provider_error', completed_at = datetime('now') WHERE id = ?"
      ).bind(syncRunId).run();
      return c.json({ error: "gsc_query_failed", message: "Google Search Console could not complete this analytics query." }, 502);
    }

    const data = await providerResponse.json() as { rows?: GscSyncRow[] };
    const rows = Array.isArray(data.rows) ? data.rows.slice(0, 1000) : [];
    for (let offset = 0; offset < rows.length; offset += 100) {
      const chunk = rows.slice(offset, offset + 100);
      const statements = await Promise.all(chunk.map(async (row, index) => {
        const keys = Array.isArray(row.keys) ? row.keys : [];
        const keysJson = JSON.stringify(keys);
        const rowKey = await sha256Base64Url(keysJson);
        return db.prepare(
          `INSERT INTO gsc_performance_rows
            (id, sync_run_id, row_key, keys_json, clicks, impressions, ctr, position)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          `${syncRunId}-${offset + index}`,
          syncRunId,
          rowKey,
          keysJson,
          Number.isFinite(row.clicks) ? row.clicks : 0,
          Number.isFinite(row.impressions) ? row.impressions : 0,
          Number.isFinite(row.ctr) ? row.ctr : 0,
          Number.isFinite(row.position) ? row.position : 0
        );
      }));
      await db.batch(statements);
    }

    await db.batch([
      db.prepare(
        "UPDATE gsc_sync_runs SET status = 'completed', row_count = ?, completed_at = datetime('now') WHERE id = ?"
      ).bind(rows.length, syncRunId),
      db.prepare(
        "UPDATE integrations SET last_synced_at = datetime('now') WHERE id = ?"
      ).bind(token.integration.id)
    ]);
    await writeSecurityAuditEvent(db, workspaceId, identity.id, "gsc.snapshot_created", "gsc_sync_run", syncRunId, { dimension, row_count: rows.length, start_date: startDate, end_date: endDate });

    return c.json({
      sync_run: {
        id: syncRunId,
        status: "completed",
        source: "Google Search Console API",
        data_state: "reported_by_google",
        property: propertyUrl,
        start_date: startDate,
        end_date: endDate,
        dimension,
        row_count: rows.length,
        row_limit: 1000
      },
      rows
    }, 201);
  } catch {
    await db.prepare("DELETE FROM gsc_performance_rows WHERE sync_run_id = ?").bind(syncRunId).run();
    await db.prepare(
      "UPDATE gsc_sync_runs SET status = 'failed', error_code = 'sync_storage_error', completed_at = datetime('now') WHERE id = ?"
    ).bind(syncRunId).run();
    return c.json({ error: "gsc_sync_failed", message: "The Search Console report could not be saved. Review the connection and retry." }, 500);
  }
});

app.get("/api/v1/workspaces/:workspaceId/sites/:siteId/gsc/sync-runs/:syncRunId/rows", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const syncRunId = c.req.param("syncRunId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);

  const run = await db.prepare(
    `SELECT id, property_url, dimension, start_date, end_date, status, row_count
     FROM gsc_sync_runs
     WHERE id = ? AND workspace_id = ? AND site_id = ? AND status = 'completed'
     LIMIT 1`
  ).bind(syncRunId, workspaceId, siteId).first<{
    id: string; property_url: string; dimension: string; start_date: string;
    end_date: string; status: string; row_count: number;
  }>();
  if (!run) return c.json({ error: "not_found", message: "Saved Search Console snapshot not found." }, 404);

  const rows = await db.prepare(
    `SELECT keys_json, clicks, impressions, ctr, position
     FROM gsc_performance_rows
     WHERE sync_run_id = ?
     ORDER BY clicks DESC, impressions DESC
     LIMIT 1000`
  ).bind(syncRunId).all<{
    keys_json: string; clicks: number; impressions: number; ctr: number; position: number;
  }>();

  return c.json({
    sync_run: {
      id: run.id,
      status: run.status,
      source: "Google Search Console API",
      data_state: "reported_by_google",
      property: run.property_url,
      start_date: run.start_date,
      end_date: run.end_date,
      dimension: run.dimension,
      row_count: run.row_count,
      row_limit: 1000
    },
    rows: (rows.results ?? []).map((row) => {
      let keys: string[] = [];
      try {
        const parsed: unknown = JSON.parse(row.keys_json);
        if (Array.isArray(parsed) && parsed.every((value) => typeof value === "string")) keys = parsed;
      } catch { /* ignore malformed stored row data */ }
      return { keys, clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position };
    })
  });
});

app.get("/api/v1/workspaces/:workspaceId/sites/:siteId/gsc/trends", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  const site = await db.prepare("SELECT id FROM sites WHERE id = ? AND workspace_id = ?")
    .bind(siteId, workspaceId).first<{ id: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);

  const trends = await db.prepare(
    `SELECT r.id, r.start_date, r.end_date, r.created_at, r.row_count,
            SUM(p.clicks) AS clicks,
            SUM(p.impressions) AS impressions,
            CASE WHEN SUM(p.impressions) > 0
              THEN SUM(p.clicks) * 1.0 / SUM(p.impressions) ELSE 0 END AS ctr,
            CASE WHEN SUM(p.impressions) > 0
              THEN SUM(p.position * p.impressions) / SUM(p.impressions) ELSE 0 END AS average_position
     FROM gsc_sync_runs r
     LEFT JOIN gsc_performance_rows p ON p.sync_run_id = r.id
     WHERE r.workspace_id = ? AND r.site_id = ?
       AND r.dimension = 'query' AND r.status = 'completed'
     GROUP BY r.id
     ORDER BY r.created_at DESC
     LIMIT 12`
  ).bind(workspaceId, siteId).all<{
    id: string; start_date: string; end_date: string; created_at: string; row_count: number;
    clicks: number | null; impressions: number | null; ctr: number | null; average_position: number | null;
  }>();

  const points = (trends.results ?? []).reverse().map((item) => ({
    sync_run_id: item.id,
    start_date: item.start_date,
    end_date: item.end_date,
    captured_at: item.created_at,
    row_count: item.row_count,
    clicks: item.clicks ?? 0,
    impressions: item.impressions ?? 0,
    ctr: item.ctr ?? 0,
    average_position: item.average_position ?? 0,
    metrics_scope: "saved_query_rows_only"
  }));
  return c.json({
    source: "Google Search Console API",
    measurement: "saved_report_snapshots",
    note: "Each point covers the saved query rows only, not all Search Console traffic. Snapshot date ranges may overlap.",
    points
  });
});

app.get("/api/v1/workspaces/:workspaceId/sites/:siteId/gsc/sync-runs", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);

  const site = await db.prepare("SELECT id FROM sites WHERE id = ? AND workspace_id = ? LIMIT 1")
    .bind(siteId, workspaceId).first<{ id: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);

  const runs = await db.prepare(
    `SELECT id, property_url, dimension, start_date, end_date, status, row_count, error_code, created_at, completed_at
     FROM gsc_sync_runs
     WHERE workspace_id = ? AND site_id = ?
     ORDER BY created_at DESC
     LIMIT 20`
  ).bind(workspaceId, siteId).all();
  return c.json({ sync_runs: runs.results ?? [] });
});


type BrowserRunApiResponse<T> = {
  success?: boolean;
  errors?: Array<{ code?: number; message?: string }>;
  result?: T;
};

type BrowserRunRecord = {
  url?: string;
  status?: string;
  outcome?: string;
  html?: string;
  metadata?: {
    status?: number;
    title?: string;
    url?: string;
    contentType?: string;
  };
};

type BrowserRunCrawlResult = {
  id?: string;
  status?: string;
  total?: number;
  finished?: number;
  browserSecondsUsed?: number;
  robots?: Array<{ origin?: string; state?: string; status?: number }>;
  records?: BrowserRunRecord[];
};

function browserRunConfigured(env: Bindings): boolean {
  // Live crawling is opt-in because provider quotas/pricing can change.
  return env.ENABLE_LIVE_CRAWLER === "true" &&
    !!env.CLOUDFLARE_ACCOUNT_ID?.trim() &&
    !!env.BROWSER_RUN_API_TOKEN?.trim();
}

async function browserRunRequest<T>(
  env: Bindings,
  path: string,
  init: RequestInit = {}
): Promise<BrowserRunApiResponse<T>> {
  if (!browserRunConfigured(env)) throw new Error("browser_run_not_configured");
  const routePath = path.split("/").filter(Boolean).join("/");
  const url = new URL(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID!)}/browser-run/${routePath}`);
  const response = await fetch(url.toString(), {
    ...init,
    headers: {
      Authorization: `Bearer ${env.BROWSER_RUN_API_TOKEN}`,
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {})
    },
    redirect: "error"
  });
  const payload = await response.json() as BrowserRunApiResponse<T>;
  if (!response.ok || payload.success === false) {
    const providerCode = payload.errors?.[0]?.code;
    throw new Error(`browser_run_provider_error:${providerCode ?? response.status}`);
  }
  return payload;
}

async function getAuditRunForWorkspace(
  db: D1Database,
  workspaceId: string,
  siteId: string,
  auditRunId: string
): Promise<Record<string, unknown> | null> {
  return db.prepare(
    `SELECT id, site_id, workspace_id, status, provider, provider_job_id, error_code,
            pages_crawled, issue_count, total_urls, finished_urls, robots_json,
            provider_seconds_used, page_limit, started_at, completed_at, created_at, summary_json
     FROM audit_runs
     WHERE id = ? AND workspace_id = ? AND site_id = ?
     LIMIT 1`
  ).bind(auditRunId, workspaceId, siteId).first<Record<string, unknown>>();
}

async function saveBrowserRunResults(
  db: D1Database,
  auditRunId: string,
  siteHostname: string,
  result: BrowserRunCrawlResult,
  pageLimit: number
): Promise<{ pagesCrawled: number; issueCount: number; totalUrls: number }> {
  const records = Array.isArray(result.records) ? result.records.slice(0, pageLimit) : [];
  const pageStatements: D1PreparedStatement[] = [];
  const issueStatements: D1PreparedStatement[] = [];
  const linkStatements: D1PreparedStatement[] = [];
  let pagesCrawled = 0;
  let issueCount = 0;
  const seen = new Set<string>();

  for (const record of records) {
    if (!record.url || !isSameHostnamePage(siteHostname, record.url)) continue;
    if (seen.has(record.url)) continue;
    seen.add(record.url);

    const crawlStatus = ["completed", "disallowed", "skipped", "errored", "cancelled"].includes(record.status ?? "")
      ? record.status!
      : "errored";
    const html = typeof record.html === "string" ? record.html : "";
    const htmlBytes = new TextEncoder().encode(html).byteLength;
    const signals = html && htmlBytes <= 512 * 1024 ? extractHtmlPageSignals(html) : null;
    const httpStatus = Number.isInteger(record.metadata?.status) ? record.metadata!.status! : null;

    if (crawlStatus === "completed" && record.outcome === "success") pagesCrawled += 1;
    pageStatements.push(db.prepare(
      `INSERT OR REPLACE INTO audit_pages
        (id, audit_run_id, url, crawl_status, outcome, http_status, title, description,
         canonical_url, content_type, content_bytes, word_count, h1_count, robots_meta, has_json_ld)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      crypto.randomUUID(), auditRunId, record.url, crawlStatus, record.outcome ?? null,
      httpStatus, signals?.title ?? record.metadata?.title ?? null,
      signals?.description ?? null, signals?.canonicalUrl ?? null,
      record.metadata?.contentType ?? null, html ? htmlBytes : null,
      signals?.wordCount ?? 0, signals?.h1Count ?? 0, signals?.robots ?? null,
      signals?.hasJsonLd ? 1 : 0
    ));

    if (signals && html) {
      const internalLinks = extractInternalLinks(html, record.url, siteHostname, 200);
      for (const link of internalLinks) {
        linkStatements.push(db.prepare(
          `INSERT OR IGNORE INTO audit_links
            (id, audit_run_id, source_url, target_url, anchor_text, rel_nofollow)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).bind(crypto.randomUUID(), auditRunId, record.url, link.targetUrl, link.anchorText, link.nofollow ? 1 : 0));
      }
      const findings = analyzeHtmlSnapshot({ html, pageUrl: record.url });
      for (const finding of findings) {
        issueStatements.push(db.prepare(
          `INSERT INTO audit_issues
            (id, audit_run_id, url, rule_id, severity, title, evidence_json, recommendation)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          crypto.randomUUID(), auditRunId, finding.url, finding.ruleId, finding.severity,
          finding.title, JSON.stringify(finding.evidence), finding.recommendation
        ));
      }
    } else if (crawlStatus === "completed" && htmlBytes > 512 * 1024) {
      issueStatements.push(db.prepare(
        `INSERT INTO audit_issues
          (id, audit_run_id, url, rule_id, severity, title, evidence_json, recommendation)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        crypto.randomUUID(), auditRunId, record.url, "HTML_SNAPSHOT_TOO_LARGE", "info",
        "Page snapshot exceeded the local analysis limit",
        JSON.stringify({ contentBytes: htmlBytes, maximumBytes: 512 * 1024 }),
        "The page was crawled but not analyzed by the local HTML rules because its HTML exceeded 512 KiB."
      ));
    }
  }

  for (let offset = 0; offset < pageStatements.length; offset += 50) {
    await db.batch(pageStatements.slice(offset, offset + 50));
  }
  for (let offset = 0; offset < issueStatements.length; offset += 50) {
    await db.batch(issueStatements.slice(offset, offset + 50));
  }
  for (let offset = 0; offset < linkStatements.length; offset += 50) {
    await db.batch(linkStatements.slice(offset, offset + 50));
  }

  const issueTotal = issueStatements.length;
  const robots = Array.isArray(result.robots) ? result.robots.slice(0, 50) : [];
  const totalUrls = Number.isFinite(result.total) ? Math.max(0, Math.trunc(Number(result.total))) : records.length;
  await db.prepare(
    `UPDATE audit_runs
     SET status = 'completed', completed_at = datetime('now'), pages_crawled = ?,
         issue_count = ?, total_urls = ?, finished_urls = ?, robots_json = ?,
         provider_seconds_used = ?, summary_json = ?
     WHERE id = ?`
  ).bind(
    pagesCrawled, issueTotal, totalUrls, Number.isFinite(result.finished) ? result.finished : records.length,
    JSON.stringify(robots), Number.isFinite(result.browserSecondsUsed) ? result.browserSecondsUsed : null,
    JSON.stringify({
      providerStatus: result.status ?? "completed",
      pagesReturned: records.length,
      pagesCrawled,
      issues: issueTotal,
      robots,
      crawlingMode: "static_html",
      renderJavaScript: false
    }),
    auditRunId
  ).run();

  return { pagesCrawled, issueCount: issueTotal, totalUrls };
}

app.post("/api/v1/workspaces/:workspaceId/sites/:siteId/crawls", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin", "analyst"].includes(membership.role)) {
    return c.json({ error: "forbidden", message: "Your workspace role cannot start audits." }, 403);
  }
  if (!browserRunConfigured(c.env)) {
    return c.json({
      error: "crawler_not_configured",
      message: "Configure CLOUDFLARE_ACCOUNT_ID and the BROWSER_RUN_API_TOKEN Worker secret to enable live crawling."
    }, 503);
  }

  const site = await db.prepare(
    `SELECT id, hostname, canonical_url, verification_status
     FROM sites WHERE id = ? AND workspace_id = ? LIMIT 1`
  ).bind(siteId, workspaceId).first<{
    id: string; hostname: string; canonical_url: string; verification_status: string;
  }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);
  if (site.verification_status !== "verified") {
    return c.json({ error: "site_not_verified", message: "Verify ownership with the DNS TXT record before starting a live audit." }, 409);
  }

  let startUrl: URL;
  try {
    startUrl = new URL(site.canonical_url);
  } catch {
    return c.json({ error: "invalid_registered_site", message: "The registered website URL is invalid." }, 409);
  }
  if (!isSameHostnamePage(site.hostname, startUrl.toString())) {
    return c.json({ error: "registered_site_mismatch", message: "The saved website hostname does not match its canonical URL." }, 409);
  }

  const body = await readJson(c);
  const requestedLimit = typeof body?.page_limit === "number" ? body.page_limit : 5;
  const pageLimit = Math.max(1, Math.min(10, Math.floor(requestedLimit)));
  const source = body?.source === "sitemaps" ? "sitemaps" : "all";

  const auditRunId = crypto.randomUUID();
  const reservation = await db.prepare(
    `INSERT INTO audit_runs
      (id, site_id, workspace_id, status, started_at, provider, started_by, page_limit)
     SELECT ?, ?, ?, 'queued', datetime('now'), 'cloudflare-browser-run', ?, ?
     WHERE (SELECT COUNT(*) FROM audit_runs
            WHERE provider = 'cloudflare-browser-run' AND created_at >= datetime('now', '-1 day')) < 3
       AND NOT EXISTS (
            SELECT 1 FROM audit_runs
            WHERE site_id = ? AND provider = 'cloudflare-browser-run'
              AND created_at >= datetime('now', '-6 hours')
              AND status IN ('queued', 'running', 'completed')
       )
     RETURNING id`
  ).bind(auditRunId, siteId, workspaceId, identity.id, pageLimit, siteId)
    .first<{ id: string }>();

  if (!reservation) {
    return c.json({
      error: "crawler_quota_reached",
      message: "WebScope allows at most three live crawl jobs per Cloudflare account per day and one audit per website every six hours."
    }, 429);
  }

  try {
    const providerResponse = await browserRunRequest<string>(c.env, "crawl", {
      method: "POST",
      body: JSON.stringify({
        url: startUrl.toString(),
        limit: pageLimit,
        depth: 2,
        source,
        formats: ["html"],
        render: false,
        crawlPurposes: ["search"],
        contentUse: "reference",
        maxAge: 3600,
        options: { includeExternalLinks: false, includeSubdomains: false }
      })
    });
    const providerJobId = typeof providerResponse.result === "string" ? providerResponse.result : "";
    if (!providerJobId) throw new Error("browser_run_missing_job_id");

    await db.prepare(
      "UPDATE audit_runs SET status = 'running', provider_job_id = ? WHERE id = ? AND workspace_id = ?"
    ).bind(providerJobId, auditRunId, workspaceId).run();
    await writeSecurityAuditEvent(db, workspaceId, identity.id, "crawl.started", "audit_run", auditRunId, { page_limit: pageLimit, source });

    return c.json({
      audit_run: {
        id: auditRunId,
        status: "running",
        provider: "Cloudflare Browser Run",
        page_limit: pageLimit,
        source,
        render: false,
        robots_policy: "respected_by_provider",
        content_use: "reference"
      }
    }, 202);
  } catch (error) {
    const code = error instanceof Error && error.message.startsWith("browser_run_provider_error:")
      ? error.message.slice("browser_run_provider_error:".length)
      : "provider_start_failed";
    await db.prepare(
      "UPDATE audit_runs SET status = 'failed', error_code = ?, completed_at = datetime('now') WHERE id = ?"
    ).bind(code, auditRunId).run();
    return c.json({ error: "crawler_start_failed", message: "Cloudflare Browser Run could not start this audit. Check the token permission and account usage limits." }, 502);
  }
});

app.get("/api/v1/workspaces/:workspaceId/sites/:siteId/crawls", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);

  const site = await db.prepare("SELECT id FROM sites WHERE id = ? AND workspace_id = ? LIMIT 1")
    .bind(siteId, workspaceId).first<{ id: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);

  const runs = await db.prepare(
    `SELECT id, status, provider, error_code, pages_crawled, issue_count,
            total_urls, finished_urls, page_limit, started_at, completed_at, created_at
     FROM audit_runs WHERE workspace_id = ? AND site_id = ?
       AND provider = 'cloudflare-browser-run'
     ORDER BY created_at DESC LIMIT 10`
  ).bind(workspaceId, siteId).all();
  return c.json({ crawls: runs.results ?? [] });
});

app.get("/api/v1/workspaces/:workspaceId/sites/:siteId/crawls/:auditRunId/links", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const auditRunId = c.req.param("auditRunId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  const run = await getAuditRunForWorkspace(db, workspaceId, siteId, auditRunId);
  if (!run || run.provider !== "cloudflare-browser-run" || run.status !== "completed") {
    return c.json({ error: "not_found", message: "Completed crawl run not found." }, 404);
  }
  const summary = await db.prepare(
    `SELECT COUNT(*) AS link_count,
            COUNT(DISTINCT target_url) AS unique_targets,
            COUNT(DISTINCT source_url) AS source_pages,
            COALESCE(SUM(CASE WHEN rel_nofollow = 1 THEN 1 ELSE 0 END), 0) AS nofollow_count
     FROM audit_links WHERE audit_run_id = ?`
  ).bind(auditRunId).first<{
    link_count: number; unique_targets: number; source_pages: number; nofollow_count: number;
  }>();
  const links = await db.prepare(
    `SELECT source_url, target_url, anchor_text, rel_nofollow
     FROM audit_links WHERE audit_run_id = ?
     ORDER BY source_url, target_url LIMIT 1000`
  ).bind(auditRunId).all();
  return c.json({
    summary: summary ?? { link_count: 0, unique_targets: 0, source_pages: 0, nofollow_count: 0 },
    links: links.results ?? [],
    measurement: "same_hostname_links_from_crawled_html",
    limitation: "Only links in returned HTML pages are counted. This is not a full-site graph when the crawl page limit is reached."
  });
});

app.get("/api/v1/workspaces/:workspaceId/sites/:siteId/crawls/:auditRunId/export.csv", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const auditRunId = c.req.param("auditRunId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  const run = await getAuditRunForWorkspace(db, workspaceId, siteId, auditRunId);
  if (!run || run.provider !== "cloudflare-browser-run" || run.status !== "completed") {
    return c.json({ error: "not_found", message: "Completed crawl run not found." }, 404);
  }
  const pages = await db.prepare(
    `SELECT 'page' AS record_type, url, crawl_status AS status, http_status,
            title, description, canonical_url, word_count, h1_count,
            NULL AS rule_id, NULL AS severity, NULL AS recommendation
     FROM audit_pages WHERE audit_run_id = ?`
  ).bind(auditRunId).all();
  const issues = await db.prepare(
    `SELECT 'issue' AS record_type, url, NULL AS status, NULL AS http_status,
            title, NULL AS description, NULL AS canonical_url, NULL AS word_count,
            NULL AS h1_count, rule_id, severity, recommendation,
            NULL AS source_url, NULL AS target_url, NULL AS anchor_text, NULL AS rel_nofollow
     FROM audit_issues WHERE audit_run_id = ?`
  ).bind(auditRunId).all();
  const links = await db.prepare(
    `SELECT 'link' AS record_type, source_url AS url, NULL AS status, NULL AS http_status,
            anchor_text AS title, NULL AS description, target_url AS canonical_url,
            NULL AS word_count, NULL AS h1_count, 'INTERNAL_LINK' AS rule_id,
            CASE WHEN rel_nofollow = 1 THEN 'nofollow' ELSE 'follow' END AS severity,
            NULL AS recommendation, source_url, target_url, anchor_text, rel_nofollow
     FROM audit_links WHERE audit_run_id = ? ORDER BY source_url, target_url`
  ).bind(auditRunId).all();
  const columns = ["record_type", "url", "status", "http_status", "title", "description", "canonical_url", "word_count", "h1_count", "rule_id", "severity", "recommendation", "source_url", "target_url", "anchor_text", "rel_nofollow"];
  const csvCell = (value: unknown) => {
    let textValue = value === null || value === undefined ? "" : String(value);
    // Prevent spreadsheet formula execution when CSV is opened in Excel/Sheets.
    if (/^[\s]*[=+@-]/.test(textValue)) textValue = "'" + textValue;
    return '"' + textValue.replace(/"/g, '""') + '"';
  };
  const rows = [...(pages.results ?? []), ...(issues.results ?? []), ...(links.results ?? [])] as Array<Record<string, unknown>>;
  const csv = [columns.join(","), ...rows.map((row) => columns.map((column) => csvCell(row[column])).join(","))].join("\r\n");
  return new Response("\uFEFF" + csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="webscope-audit-${auditRunId}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
});

app.get("/api/v1/workspaces/:workspaceId/sites/:siteId/crawls/:auditRunId", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const auditRunId = c.req.param("auditRunId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);

  const run = await getAuditRunForWorkspace(db, workspaceId, siteId, auditRunId) as {
    id: string; status: string; provider_job_id: string | null; error_code: string | null;
    provider: string; page_limit: number; pages_crawled: number; issue_count: number;
    total_urls: number; finished_urls: number; robots_json: string | null;
    provider_seconds_used: number | null; summary_json: string | null;
    created_at: string; started_at: string | null; completed_at: string | null;
  } | null;
  if (!run || run.provider !== "cloudflare-browser-run") {
    return c.json({ error: "not_found", message: "Crawl run not found." }, 404);
  }

  if (["queued", "running"].includes(run.status)) {
    if (!run.provider_job_id || !browserRunConfigured(c.env)) {
      return c.json({ error: "crawler_job_unavailable", message: "The external crawl job cannot be checked. Verify the Browser Run configuration." }, 503);
    }
    try {
      const poll = await browserRunRequest<BrowserRunCrawlResult>(
        c.env,
        `crawl/${encodeURIComponent(run.provider_job_id)}?limit=1`,
        { method: "GET" }
      );
      const providerStatus = poll.result?.status ?? "running";
      if (providerStatus === "running") {
        return c.json({ audit_run: { ...run, provider_status: providerStatus } });
      }
      if (providerStatus !== "completed") {
        await db.prepare(
          "UPDATE audit_runs SET status = 'failed', error_code = ?, completed_at = datetime('now') WHERE id = ?"
        ).bind(providerStatus, auditRunId).run();
        return c.json({ audit_run: { ...run, status: "failed", error_code: providerStatus } });
      }

      const full = await browserRunRequest<BrowserRunCrawlResult>(
        c.env,
        `crawl/${encodeURIComponent(run.provider_job_id)}?limit=${run.page_limit}`,
        { method: "GET" }
      );
      const fullResult = full.result;
      if (!fullResult) throw new Error("browser_run_empty_result");

      const site = await db.prepare("SELECT hostname FROM sites WHERE id = ? AND workspace_id = ?")
        .bind(siteId, workspaceId).first<{ hostname: string }>();
      if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);

      const saved = await saveBrowserRunResults(db, auditRunId, site.hostname, fullResult, run.page_limit);
      const updated = await getAuditRunForWorkspace(db, workspaceId, siteId, auditRunId);
      const pages = await db.prepare(
        `SELECT url, crawl_status, outcome, http_status, title, description, canonical_url,
                content_type, content_bytes, word_count, h1_count, robots_meta, has_json_ld
         FROM audit_pages WHERE audit_run_id = ? ORDER BY url LIMIT 25`
      ).bind(auditRunId).all();
      const issues = await db.prepare(
        `SELECT url, rule_id, severity, title, evidence_json, recommendation
         FROM audit_issues WHERE audit_run_id = ?
         ORDER BY CASE severity WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 WHEN 'low' THEN 4 ELSE 5 END
         LIMIT 100`
      ).bind(auditRunId).all();
      return c.json({ audit_run: updated, crawl: saved, pages: pages.results ?? [], issues: issues.results ?? [] });
    } catch {
      await db.prepare(
        "UPDATE audit_runs SET status = 'failed', error_code = 'result_fetch_failed', completed_at = datetime('now') WHERE id = ?"
      ).bind(auditRunId).run();
      return c.json({ error: "crawler_result_failed", message: "The crawl completed but its results could not be processed. Check the provider job and try another audit." }, 502);
    }
  }

  const pages = await db.prepare(
    `SELECT url, crawl_status, outcome, http_status, title, description, canonical_url,
            content_type, content_bytes, word_count, h1_count, robots_meta, has_json_ld
     FROM audit_pages WHERE audit_run_id = ? ORDER BY url LIMIT 25`
  ).bind(auditRunId).all();
  const issues = await db.prepare(
    `SELECT url, rule_id, severity, title, evidence_json, recommendation
     FROM audit_issues WHERE audit_run_id = ?
     ORDER BY CASE severity WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 WHEN 'low' THEN 4 ELSE 5 END
     LIMIT 100`
  ).bind(auditRunId).all();
  let robots: unknown[] = [];
  try {
    const value: unknown = JSON.parse(run.robots_json ?? "[]");
    if (Array.isArray(value)) robots = value;
  } catch { /* invalid provider response */ }
  return c.json({ audit_run: run, pages: pages.results ?? [], issues: issues.results ?? [], robots });
});



type GoogleUrlInspectionResult = {
  indexStatusResult?: {
    verdict?: string;
    coverageState?: string;
    indexingState?: string;
    robotsTxtState?: string;
    pageFetchState?: string;
    googleCanonical?: string;
    userCanonical?: string;
    lastCrawlTime?: string;
    sitemap?: string[];
    referringUrls?: string[];
  };
  mobileUsabilityResult?: { verdict?: string; issues?: Array<{ issueType?: string; severity?: string }> };
  richResultsResult?: { verdict?: string; detectedItems?: Array<{ richResultType?: string; items?: unknown[] }> };
};

app.post("/api/v1/workspaces/:workspaceId/sites/:siteId/url-inspections", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin", "analyst"].includes(membership.role)) {
    return c.json({ error: "forbidden", message: "Your role cannot inspect URLs." }, 403);
  }

  const body = await readJson(c);
  const rawUrl = typeof body?.url === "string" ? body.url.trim() : "";
  if (!rawUrl || rawUrl.length > 2048) {
    return c.json({ error: "invalid_inspection_url", message: "Provide a URL up to 2,048 characters." }, 400);
  }

  const site = await db.prepare(
    "SELECT id, hostname FROM sites WHERE id = ? AND workspace_id = ? LIMIT 1"
  ).bind(siteId, workspaceId).first<{ id: string; hostname: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);

  let inspectionUrl: string;
  try {
    const url = new URL(rawUrl);
    if (!isSameHostnamePage(site.hostname, url.toString())) throw new Error("host mismatch");
    url.hash = "";
    inspectionUrl = url.toString();
  } catch {
    return c.json({ error: "inspection_url_outside_site", message: "Inspect only an HTTP(S) URL on the exact registered website hostname, using standard web ports." }, 400);
  }

  const token = await getGscAccessToken(c.env, db, workspaceId, siteId);
  if (!token) return c.json({ error: "gsc_reconnect_required", message: "Connect or re-authorize Google Search Console first." }, 409);
  const propertyUrl = token.integration.external_account_ref;
  if (!propertyUrl || !isRelatedSearchConsoleProperty(site.hostname, propertyUrl)) {
    return c.json({ error: "gsc_property_not_selected", message: "Select a Search Console property that matches this website first." }, 409);
  }

  const inspectionId = crypto.randomUUID();
  const reservation = await db.prepare(
    `INSERT INTO url_inspection_runs
      (id, workspace_id, site_id, requested_by, property_url, inspection_url, result_json)
     SELECT ?, ?, ?, ?, ?, ?, '{}'
     WHERE (SELECT COUNT(*) FROM url_inspection_runs
            WHERE site_id = ? AND created_at >= datetime('now', '-1 day')) < 20
       AND NOT EXISTS (
            SELECT 1 FROM url_inspection_runs
            WHERE site_id = ? AND inspection_url = ?
              AND created_at >= datetime('now', '-5 minutes')
       )
     RETURNING id`
  ).bind(inspectionId, workspaceId, siteId, identity.id, propertyUrl, inspectionUrl, siteId, siteId, inspectionUrl)
    .first<{ id: string }>();

  if (!reservation) {
    return c.json({
      error: "url_inspection_rate_limited",
      message: "WebScope allows up to 20 URL inspections per website per rolling day and one inspection of the same URL every five minutes."
    }, 429);
  }

  const languageCode = typeof body?.language_code === "string" &&
    /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(body.language_code)
      ? body.language_code
      : "en-US";

  try {
    const response = await fetch("https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({ inspectionUrl, siteUrl: propertyUrl, languageCode }),
      redirect: "error"
    });

    const payload = await response.json() as {
      inspectionResult?: GoogleUrlInspectionResult;
      error?: { code?: number; message?: string };
    };
    if (!response.ok || !payload.inspectionResult) {
      const errorCode = response.status === 403 ? "property_permission_error" :
        response.status === 429 ? "google_quota_exceeded" : "google_inspection_failed";
      await db.prepare(
        "UPDATE url_inspection_runs SET error_code = ?, result_json = '{}' WHERE id = ?"
      ).bind(errorCode, inspectionId).run();
      const status = response.status === 429 ? 429 : response.status === 403 ? 403 : 502;
      return c.json({
        error: errorCode,
        message: response.status === 429
          ? "Google Search Console URL Inspection quota was reached. Try later."
          : response.status === 403
            ? "The connected Google account cannot inspect this property."
            : "Google Search Console could not inspect this URL."
      }, status);
    }

    const result = payload.inspectionResult;
    const index = result.indexStatusResult ?? {};
    const stored = {
      index_status: {
        verdict: index.verdict ?? "UNKNOWN",
        coverage_state: index.coverageState ?? null,
        indexing_state: index.indexingState ?? null,
        robots_txt_state: index.robotsTxtState ?? null,
        page_fetch_state: index.pageFetchState ?? null,
        google_canonical: index.googleCanonical ?? null,
        user_canonical: index.userCanonical ?? null,
        last_crawl_time: index.lastCrawlTime ?? null,
        sitemaps: (index.sitemap ?? []).slice(0, 20),
        referring_urls: (index.referringUrls ?? []).slice(0, 20)
      },
      mobile_usability: result.mobileUsabilityResult ? {
        verdict: result.mobileUsabilityResult.verdict ?? "UNKNOWN",
        issues: (result.mobileUsabilityResult.issues ?? []).slice(0, 20)
      } : null,
      rich_results: result.richResultsResult ? {
        verdict: result.richResultsResult.verdict ?? "UNKNOWN",
        detected_items: (result.richResultsResult.detectedItems ?? []).slice(0, 20).map((item) => ({
          type: item.richResultType ?? "unknown",
          item_count: Array.isArray(item.items) ? item.items.length : 0
        }))
      } : null,
      source: "Google Search Console URL Inspection API",
      inspected_version: "indexed_version_only"
    };

    await db.prepare(
      `UPDATE url_inspection_runs
       SET verdict = ?, coverage_state = ?, indexing_state = ?, page_fetch_state = ?,
           robots_txt_state = ?, last_crawl_time = ?, result_json = ?
       WHERE id = ?`
    ).bind(
      stored.index_status.verdict,
      stored.index_status.coverage_state,
      stored.index_status.indexing_state,
      stored.index_status.page_fetch_state,
      stored.index_status.robots_txt_state,
      stored.index_status.last_crawl_time,
      JSON.stringify(stored),
      inspectionId
    ).run();

    return c.json({
      inspection: {
        id: inspectionId,
        url: inspectionUrl,
        property: propertyUrl,
        ...stored,
        inspected_at: new Date().toISOString()
      },
      quota: { webscope_daily_limit: 20, repeat_url_cooldown_seconds: 300 }
    }, 201);
  } catch {
    await db.prepare(
      "UPDATE url_inspection_runs SET error_code = 'inspection_transport_error', result_json = '{}' WHERE id = ?"
    ).bind(inspectionId).run();
    return c.json({ error: "inspection_transport_error", message: "The URL Inspection request could not be completed." }, 502);
  }
});


app.get("/api/v1/workspaces/:workspaceId/sites/:siteId/gsc/sitemaps", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  const site = await db.prepare("SELECT id, hostname FROM sites WHERE id = ? AND workspace_id = ? LIMIT 1")
    .bind(siteId, workspaceId).first<{ id: string; hostname: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);

  const token = await getGscAccessToken(c.env, db, workspaceId, siteId);
  if (!token) return c.json({ error: "gsc_reconnect_required", message: "Connect or re-authorize Google Search Console first." }, 409);
  const propertyUrl = token.integration.external_account_ref;
  if (!propertyUrl || !isRelatedSearchConsoleProperty(site.hostname, propertyUrl)) {
    return c.json({ error: "gsc_property_not_selected", message: "Select a matching Search Console property first." }, 409);
  }

  const endpoint = new URL(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(propertyUrl)}/sitemaps`);
  const response = await fetch(endpoint.toString(), {
    method: "GET",
    headers: { Authorization: `Bearer ${token.accessToken}`, Accept: "application/json" },
    redirect: "error"
  });
  const data = await response.json() as {
    sitemap?: Array<{
      path?: string; lastSubmitted?: string; isPending?: boolean; isSitemapsIndex?: boolean;
      lastDownloaded?: string; warnings?: string; errors?: string;
      contents?: Array<{ type?: string; submitted?: string; indexed?: string }>;
    }>;
  };
  if (!response.ok) {
    return c.json({ error: "gsc_sitemaps_query_failed", message: "Google Search Console could not list this property's submitted sitemaps." }, 502);
  }
  return c.json({
    property: propertyUrl,
    source: "Google Search Console Sitemaps API",
    data_state: "reported_by_google",
    sitemaps: (data.sitemap ?? []).slice(0, 200).map((item) => ({
      path: item.path ?? "",
      last_submitted: item.lastSubmitted ?? null,
      last_downloaded: item.lastDownloaded ?? null,
      is_pending: item.isPending ?? false,
      is_sitemap_index: item.isSitemapsIndex ?? false,
      warnings: item.warnings ?? "0",
      errors: item.errors ?? "0",
      contents: (item.contents ?? []).slice(0, 20).map((content) => ({
        type: content.type ?? "unknown",
        submitted: content.submitted ?? "0",
        indexed: content.indexed ?? "0"
      }))
    }))
  });
});

app.get("/api/v1/workspaces/:workspaceId/sites/:siteId/url-inspections", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  const site = await db.prepare("SELECT id FROM sites WHERE id = ? AND workspace_id = ? LIMIT 1")
    .bind(siteId, workspaceId).first<{ id: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);

  const history = await db.prepare(
    `SELECT id, property_url, inspection_url, verdict, coverage_state, indexing_state,
            page_fetch_state, robots_txt_state, last_crawl_time, error_code, created_at
     FROM url_inspection_runs
     WHERE workspace_id = ? AND site_id = ?
     ORDER BY created_at DESC LIMIT 20`
  ).bind(workspaceId, siteId).all();
  return c.json({ inspections: history.results ?? [], measurement: "google_indexed_version" });
});

const agentDefinitions = [
  { key: "gsc_intelligence", name: "GSC Intelligence", description: "Summarize saved Search Console query snapshots." },
  { key: "technical_seo", name: "Technical SEO", description: "Summarize evidence from the latest technical crawl." },
  { key: "keyword_research", name: "Keyword Research", description: "Organize manually supplied and GSC-derived search terms." },
  { key: "competitor_intelligence", name: "Competitor Intelligence", description: "Summarize registered public competitor domains and snapshots." },
  { key: "geo_intelligence", name: "GEO Intelligence", description: "Summarize recorded answer-engine visibility observations." },
  { key: "aeo", name: "AEO Studio", description: "Summarize answer-readiness and recorded question observations." },
  { key: "content_intelligence", name: "Content Intelligence", description: "Aggregate page-level content and metadata findings." },
  { key: "indexing", name: "Indexing Intelligence", description: "Summarize crawl, robots and sitemap observations; it does not assert Google indexing." },
  { key: "browser_research", name: "Browser Research", description: "Summarize recorded Browser Run research jobs." },
  { key: "seo_strategy", name: "SEO Strategy", description: "Combine existing evidence into a prioritized next-step brief." }
] as const;

type AgentKey = typeof agentDefinitions[number]["key"];

function isAgentKey(value: string): value is AgentKey {
  return agentDefinitions.some((agent) => agent.key === value);
}

function classifyKeywordIntent(keyword: string): "informational" | "navigational" | "commercial" | "transactional" | "unknown" {
  const value = keyword.toLowerCase();
  if (/\b(buy|price|pricing|order|book|download|subscribe|hire|purchase)\b/.test(value)) return "transactional";
  if (/\b(best|top|review|compare|vs|versus|alternative|cheap)\b/.test(value)) return "commercial";
  if (/\b(login|sign in|official site|website|contact|address)\b/.test(value)) return "navigational";
  if (/\b(what|how|why|when|where|who|guide|meaning|tutorial|lyrics|recipe)\b/.test(value)) return "informational";
  return "unknown";
}

function validEvidenceUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

app.get("/api/v1/workspaces/:workspaceId/sites/:siteId/keywords", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  const project = await db.prepare(
    "SELECT id, name, language FROM keyword_projects WHERE workspace_id = ? AND site_id = ? ORDER BY created_at ASC LIMIT 1"
  ).bind(workspaceId, siteId).first<{ id: string; name: string; language: string }>();
  if (!project) return c.json({ project: null, keywords: [] });
  const keywords = await db.prepare(
    `SELECT id, keyword_text, language, search_intent, source_type, source_ref, notes, collected_at
     FROM keyword_observations WHERE project_id = ? ORDER BY collected_at DESC LIMIT 500`
  ).bind(project.id).all();
  return c.json({ project, keywords: keywords.results ?? [] });
});

app.post("/api/v1/workspaces/:workspaceId/sites/:siteId/keywords", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin", "analyst"].includes(membership.role)) return c.json({ error: "forbidden", message: "Your role cannot edit keyword research." }, 403);
  const body = await readJson(c);
  const keyword = typeof body?.keyword === "string" ? body.keyword.trim() : "";
  if (keyword.length < 2 || keyword.length > 160) return c.json({ error: "invalid_keyword", message: "Keyword must contain 2 to 160 characters." }, 400);
  const language = typeof body?.language === "string" && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(body.language) ? body.language : "en";
  const requestedIntent = typeof body?.intent === "string" ? body.intent : "";
  const intents = ["informational", "navigational", "commercial", "transactional", "unknown"];
  const intent = intents.includes(requestedIntent) ? requestedIntent : classifyKeywordIntent(keyword);
  const note = typeof body?.notes === "string" ? body.notes.trim().slice(0, 500) : null;

  const site = await db.prepare("SELECT id FROM sites WHERE id = ? AND workspace_id = ? LIMIT 1")
    .bind(siteId, workspaceId).first<{ id: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);

  let project = await db.prepare(
    "SELECT id FROM keyword_projects WHERE workspace_id = ? AND site_id = ? AND name = 'Primary keyword set' LIMIT 1"
  ).bind(workspaceId, siteId).first<{ id: string }>();
  if (!project) {
    const id = crypto.randomUUID();
    await db.prepare(
      "INSERT OR IGNORE INTO keyword_projects (id, workspace_id, site_id, name, language, created_by) VALUES (?, ?, ?, 'Primary keyword set', ?, ?)"
    ).bind(id, workspaceId, siteId, language, identity.id).run();
    project = await db.prepare(
      "SELECT id FROM keyword_projects WHERE workspace_id = ? AND site_id = ? AND name = 'Primary keyword set' LIMIT 1"
    ).bind(workspaceId, siteId).first<{ id: string }>();
  }
  if (!project) return c.json({ error: "keyword_project_unavailable", message: "The keyword project could not be created." }, 500);

  const normalized = keyword.toLocaleLowerCase().replace(/\s+/g, " ");
  const id = crypto.randomUUID();
  await db.prepare(
    `INSERT INTO keyword_observations
      (id, project_id, keyword_text, keyword_normalized, language, search_intent, source_type, notes, collected_by)
     VALUES (?, ?, ?, ?, ?, ?, 'manual', ?, ?)
     ON CONFLICT(project_id, keyword_normalized) DO UPDATE SET
       keyword_text = excluded.keyword_text, language = excluded.language,
       search_intent = excluded.search_intent, notes = excluded.notes,
       collected_by = excluded.collected_by, collected_at = datetime('now')`
  ).bind(id, project.id, keyword, normalized, language, intent, note, identity.id).run();

  const saved = await db.prepare(
    "SELECT id, keyword_text, language, search_intent, source_type, notes, collected_at FROM keyword_observations WHERE project_id = ? AND keyword_normalized = ?"
  ).bind(project.id, normalized).first();
  await writeSecurityAuditEvent(db, workspaceId, identity.id, "keyword.created", "keyword_observation", String((saved as { id?: string } | null)?.id ?? ""), { source_type: "manual" });
  return c.json({ keyword: saved, intent_basis: requestedIntent && intents.includes(requestedIntent) ? "user_selected" : "heuristic_suggestion", search_volume: null }, 201);
});

app.post("/api/v1/workspaces/:workspaceId/sites/:siteId/keywords/import-from-gsc", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin", "analyst"].includes(membership.role)) {
    return c.json({ error: "forbidden", message: "Your role cannot import keyword research." }, 403);
  }

  const body = await readJson(c);
  const syncRunId = typeof body?.sync_run_id === "string" ? body.sync_run_id : "";
  const run = await db.prepare(
    `SELECT id, dimension, row_count, start_date, end_date
     FROM gsc_sync_runs
     WHERE id = ? AND workspace_id = ? AND site_id = ? AND status = 'completed'
     LIMIT 1`
  ).bind(syncRunId, workspaceId, siteId).first<{
    id: string; dimension: string; row_count: number; start_date: string; end_date: string;
  }>();
  if (!run || run.dimension !== "query") {
    return c.json({ error: "gsc_snapshot_not_found", message: "Choose a completed Search Console query snapshot for this website." }, 404);
  }

  const site = await db.prepare("SELECT id FROM sites WHERE id = ? AND workspace_id = ?")
    .bind(siteId, workspaceId).first<{ id: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);

  const rows = await db.prepare(
    `SELECT keys_json, clicks, impressions, ctr, position
     FROM gsc_performance_rows WHERE sync_run_id = ? ORDER BY impressions DESC LIMIT 1000`
  ).bind(syncRunId).all<{
    keys_json: string; clicks: number; impressions: number; ctr: number; position: number;
  }>();

  let project = await db.prepare(
    "SELECT id FROM keyword_projects WHERE workspace_id = ? AND site_id = ? AND name = 'Primary keyword set' LIMIT 1"
  ).bind(workspaceId, siteId).first<{ id: string }>();
  if (!project) {
    const id = crypto.randomUUID();
    await db.prepare(
      "INSERT OR IGNORE INTO keyword_projects (id, workspace_id, site_id, name, language, created_by) VALUES (?, ?, ?, 'Primary keyword set', 'en', ?)"
    ).bind(id, workspaceId, siteId, identity.id).run();
    project = await db.prepare(
      "SELECT id FROM keyword_projects WHERE workspace_id = ? AND site_id = ? AND name = 'Primary keyword set' LIMIT 1"
    ).bind(workspaceId, siteId).first<{ id: string }>();
  }
  if (!project) return c.json({ error: "keyword_project_unavailable", message: "The keyword project could not be created." }, 500);

  const aggregated = new Map<string, { keyword: string; clicks: number; impressions: number; weightedPosition: number }>();
  for (const row of rows.results ?? []) {
    let keys: unknown;
    try { keys = JSON.parse(row.keys_json); } catch { continue; }
    const query = Array.isArray(keys) && typeof keys[0] === "string" ? keys[0].trim() : "";
    if (query.length < 2 || query.length > 160) continue;
    const normalized = query.toLocaleLowerCase().replace(/\s+/g, " ");
    const current = aggregated.get(normalized) ?? { keyword: query, clicks: 0, impressions: 0, weightedPosition: 0 };
    const impressions = row.impressions ?? 0;
    current.clicks += row.clicks ?? 0;
    current.impressions += impressions;
    current.weightedPosition += (row.position ?? 0) * impressions;
    aggregated.set(normalized, current);
  }

  const imported: Array<{ keyword: string; clicks: number; impressions: number; position: number }> = [];
  const statements: D1PreparedStatement[] = [];
  for (const [normalized, metric] of aggregated) {
    const saved = await db.prepare(
      "SELECT id, source_type FROM keyword_observations WHERE project_id = ? AND keyword_normalized = ? LIMIT 1"
    ).bind(project.id, normalized).first<{ id: string; source_type: string }>();
    const keywordId = saved?.id ?? crypto.randomUUID();
    const intent = classifyKeywordIntent(metric.keyword);
    if (!saved) {
      statements.push(db.prepare(
        `INSERT INTO keyword_observations
          (id, project_id, keyword_text, keyword_normalized, language, search_intent,
           source_type, source_ref, notes, collected_by)
         VALUES (?, ?, ?, ?, 'und', ?, 'search_console', ?, ?, ?)`
      ).bind(
        keywordId, project.id, metric.keyword, normalized, intent, syncRunId,
        "Imported from a Google Search Console query snapshot; language is not inferred.",
        identity.id
      ));
    } else if (saved.source_type === "search_console") {
      statements.push(db.prepare(
        `UPDATE keyword_observations
         SET source_ref = ?, search_intent = ?, collected_by = ?, collected_at = datetime('now')
         WHERE id = ? AND source_type = 'search_console'`
      ).bind(syncRunId, intent, identity.id, saved.id));
    }

    const averagePosition = metric.impressions > 0 ? metric.weightedPosition / metric.impressions : 0;
    statements.push(db.prepare(
      `INSERT INTO keyword_gsc_metrics
        (id, workspace_id, site_id, keyword_observation_id, sync_run_id, clicks, impressions, ctr, average_position)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(keyword_observation_id, sync_run_id) DO UPDATE SET
         clicks = excluded.clicks, impressions = excluded.impressions,
         ctr = excluded.ctr, average_position = excluded.average_position,
         collected_at = datetime('now')`
    ).bind(
      crypto.randomUUID(), workspaceId, siteId, keywordId, syncRunId,
      metric.clicks, metric.impressions,
      metric.impressions > 0 ? metric.clicks / metric.impressions : 0,
      averagePosition
    ));
    imported.push({ keyword: metric.keyword, clicks: metric.clicks, impressions: metric.impressions, position: averagePosition });
  }

  // Insert batches stay below D1's per-batch statement limit.
  for (let offset = 0; offset < statements.length; offset += 80) {
    await db.batch(statements.slice(offset, offset + 80));
  }
  await writeSecurityAuditEvent(db, workspaceId, identity.id, "keyword.gsc_snapshot_imported", "gsc_sync_run", syncRunId, { imported_count: imported.length });
  return c.json({
    imported_count: imported.length,
    snapshot: { id: run.id, start_date: run.start_date, end_date: run.end_date },
    keywords: imported,
    data_basis: "Google Search Console query rows from the selected saved snapshot",
    search_volume: "not_provided_by_this_import"
  }, 201);
});

app.get("/api/v1/workspaces/:workspaceId/sites/:siteId/keywords/performance", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  const rows = await db.prepare(
    `SELECT ko.id, ko.keyword_text, ko.language, ko.search_intent,
            km.clicks, km.impressions, km.ctr, km.average_position,
            r.start_date, r.end_date, r.created_at AS snapshot_created_at
     FROM keyword_gsc_metrics km
     INNER JOIN keyword_observations ko ON ko.id = km.keyword_observation_id
     INNER JOIN gsc_sync_runs r ON r.id = km.sync_run_id
     WHERE km.workspace_id = ? AND km.site_id = ?
     ORDER BY km.impressions DESC LIMIT 500`
  ).bind(workspaceId, siteId).all();
  return c.json({
    keywords: rows.results ?? [],
    metric_source: "Google Search Console saved query snapshots",
    search_volume: "not_available"
  });
});

app.get("/api/v1/workspaces/:workspaceId/sites/:siteId/competitors", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  const ownSite = await db.prepare("SELECT id FROM sites WHERE id = ? AND workspace_id = ?")
    .bind(siteId, workspaceId).first<{ id: string }>();
  if (!ownSite) return c.json({ error: "not_found", message: "Website not found." }, 404);
  const competitors = await db.prepare(
    `SELECT id, hostname, canonical_url, label, created_at
     FROM competitors WHERE workspace_id = ? AND site_id = ? ORDER BY created_at DESC LIMIT 100`
  ).bind(workspaceId, siteId).all();
  return c.json({ competitors: competitors.results ?? [], source_policy: "user_selected_public_domains" });
});

app.post("/api/v1/workspaces/:workspaceId/sites/:siteId/competitors", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin", "analyst"].includes(membership.role)) return c.json({ error: "forbidden", message: "Your role cannot edit competitor research." }, 403);
  const body = await readJson(c);
  const rawDomain = typeof body?.url === "string" ? body.url.trim() : "";
  let canonicalUrl: string;
  try {
    canonicalUrl = normalizePublicSiteUrl(rawDomain);
  } catch {
    return c.json({ error: "invalid_competitor_url", message: "Enter a valid public HTTP(S) website hostname." }, 400);
  }
  const hostname = new URL(canonicalUrl).hostname;
  const ownSite = await db.prepare("SELECT id, hostname FROM sites WHERE id = ? AND workspace_id = ? LIMIT 1")
    .bind(siteId, workspaceId).first<{ id: string; hostname: string }>();
  if (!ownSite) return c.json({ error: "not_found", message: "Website not found." }, 404);
  if (hostname === ownSite.hostname) return c.json({ error: "same_as_own_site", message: "This is already the registered website, not a competitor." }, 400);
  const label = typeof body?.label === "string" ? body.label.trim().slice(0, 80) || null : null;
  const id = crypto.randomUUID();
  await db.prepare(
    "INSERT OR IGNORE INTO competitors (id, workspace_id, site_id, hostname, canonical_url, label, added_by) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, workspaceId, siteId, hostname, canonicalUrl, label, identity.id).run();
  const saved = await db.prepare(
    "SELECT id, hostname, canonical_url, label, created_at FROM competitors WHERE site_id = ? AND hostname = ?"
  ).bind(siteId, hostname).first();
  await writeSecurityAuditEvent(db, workspaceId, identity.id, "competitor.registered", "competitor", String((saved as { id?: string } | null)?.id ?? ""), { hostname });
  return c.json({ competitor: saved, research_type: "public_domain_only" }, 201);
});

app.get("/api/v1/workspaces/:workspaceId/sites/:siteId/visibility-prompt-sets", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  const sets = await db.prepare(
    `SELECT id, name, language, locale, created_by, created_at
     FROM visibility_prompt_sets WHERE workspace_id = ? AND site_id = ?
     ORDER BY created_at DESC LIMIT 50`
  ).bind(workspaceId, siteId).all<{
    id: string; name: string; language: string; locale: string; created_by: string; created_at: string;
  }>();
  const result = [];
  for (const set of sets.results ?? []) {
    const items = await db.prepare(
      "SELECT id, sort_order, prompt_text, intent FROM visibility_prompt_items WHERE prompt_set_id = ? ORDER BY sort_order"
    ).bind(set.id).all();
    result.push({ ...set, prompts: items.results ?? [] });
  }
  return c.json({ prompt_sets: result, execution_mode: "manual_reproducible_sampling" });
});

app.post("/api/v1/workspaces/:workspaceId/sites/:siteId/visibility-prompt-sets", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin", "analyst"].includes(membership.role)) {
    return c.json({ error: "forbidden", message: "Your role cannot create GEO/AEO prompt sets." }, 403);
  }
  const body = await readJson(c);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const language = typeof body?.language === "string" && /^[a-z]{2,3}$/.test(body.language) ? body.language : "en";
  const locale = typeof body?.locale === "string" && /^[a-z]{2,3}-[A-Za-z0-9]{2,8}$/.test(body.locale) ? body.locale : "en-US";
  const promptInput = Array.isArray(body?.prompts) ? body.prompts : [];
  const prompts = promptInput.every((item) => typeof item === "string")
    ? promptInput.map((item) => (item as string).trim())
    : [];
  if (!Array.isArray(body?.prompts) || prompts.length !== promptInput.length ||
      name.length < 3 || name.length > 100 || prompts.length < 1 || prompts.length > 20 ||
      new Set(prompts.map((item) => item.toLocaleLowerCase())).size !== prompts.length ||
      prompts.some((item) => item.length < 8 || item.length > 1000)) {
    return c.json({ error: "invalid_prompt_set", message: "A prompt set needs a 3–100 character name and 1–20 prompts, each 8–1,000 characters." }, 400);
  }
  const site = await db.prepare("SELECT id FROM sites WHERE id = ? AND workspace_id = ?")
    .bind(siteId, workspaceId).first<{ id: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);

  const id = crypto.randomUUID();
  try {
    await db.prepare(
      "INSERT INTO visibility_prompt_sets (id, workspace_id, site_id, name, language, locale, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, workspaceId, siteId, name, language, locale, identity.id).run();
  } catch {
    return c.json({ error: "prompt_set_exists", message: "A prompt set with this name already exists for this website." }, 409);
  }
  await db.batch(prompts.map((prompt, sortOrder) => db.prepare(
    "INSERT INTO visibility_prompt_items (id, prompt_set_id, sort_order, prompt_text, intent) VALUES (?, ?, ?, ?, 'discovery')"
  ).bind(crypto.randomUUID(), id, sortOrder, prompt)));
  await writeSecurityAuditEvent(db, workspaceId, identity.id, "visibility.prompt_set_created", "visibility_prompt_set", id, { language, locale, prompt_count: prompts.length });
  return c.json({
    prompt_set: {
      id, name, language, locale,
      prompts: prompts.map((prompt, sortOrder) => ({ sort_order: sortOrder, prompt_text: prompt }))
    },
    execution_mode: "manual_reproducible_sampling",
    disclaimer: "The prompt set stores a repeatable test protocol only. It does not automatically query answer engines."
  }, 201);
});

app.post("/api/v1/workspaces/:workspaceId/sites/:siteId/visibility-observations", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin", "analyst"].includes(membership.role)) return c.json({ error: "forbidden", message: "Your role cannot record observations." }, 403);
  const body = await readJson(c);
  const platform = typeof body?.platform === "string" ? body.platform : "other";
  const resultStatus = typeof body?.result_status === "string" ? body.result_status : "not_tested";
  const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
  const allowedPlatforms = ["chatgpt", "perplexity", "gemini", "google_ai_overview", "other"];
  const allowedStatuses = ["observed", "not_observed", "not_tested"];
  if (!allowedPlatforms.includes(platform) || !allowedStatuses.includes(resultStatus) || prompt.length < 3 || prompt.length > 1000) {
    return c.json({ error: "invalid_observation", message: "Choose a supported platform/status and a prompt between 3 and 1,000 characters." }, 400);
  }
  const site = await db.prepare("SELECT id FROM sites WHERE id = ? AND workspace_id = ?")
    .bind(siteId, workspaceId).first<{ id: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);
  const excerpt = typeof body?.answer_excerpt === "string" ? body.answer_excerpt.trim().slice(0, 2000) : null;
  const evidenceUrl = validEvidenceUrl(body?.evidence_url);
  const citedDomains = Array.isArray(body?.cited_domains)
    ? body!.cited_domains.filter((item): item is string => typeof item === "string" && item.length <= 253).slice(0, 30)
    : [];
  const promptSetId = typeof body?.prompt_set_id === "string" ? body.prompt_set_id : null;
  const promptItemId = typeof body?.prompt_item_id === "string" ? body.prompt_item_id : null;
  if ((promptSetId && !promptItemId) || (!promptSetId && promptItemId)) {
    return c.json({ error: "invalid_prompt_reference", message: "Provide both a prompt set and prompt item, or neither." }, 400);
  }
  if (promptSetId && promptItemId) {
    const promptRef = await db.prepare(
      `SELECT i.id, i.prompt_text FROM visibility_prompt_items i
       INNER JOIN visibility_prompt_sets p ON p.id = i.prompt_set_id
       WHERE p.id = ? AND i.id = ? AND p.workspace_id = ? AND p.site_id = ? LIMIT 1`
    ).bind(promptSetId, promptItemId, workspaceId, siteId).first<{ id: string; prompt_text: string }>();
    if (!promptRef) return c.json({ error: "prompt_reference_not_found", message: "The prompt item does not belong to this website's prompt set." }, 400);
    if (promptRef.prompt_text !== prompt) return c.json({ error: "prompt_text_mismatch", message: "The recorded prompt must exactly match the selected prompt-set item." }, 400);
  }
  const id = crypto.randomUUID();
  await db.prepare(
    `INSERT INTO visibility_observations
      (id, workspace_id, site_id, platform, prompt_text, result_status, answer_excerpt,
       cited_domains_json, evidence_url, observation_method, checked_by, prompt_set_id, prompt_item_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?)`
  ).bind(id, workspaceId, siteId, platform, prompt, resultStatus, excerpt, JSON.stringify(citedDomains), evidenceUrl, identity.id, promptSetId, promptItemId).run();
  await writeSecurityAuditEvent(db, workspaceId, identity.id, "visibility.observation_created", "visibility_observation", id, { platform, result_status: resultStatus, prompt_set_id: promptSetId });
  return c.json({
    observation: { id, platform, prompt, result_status: resultStatus, answer_excerpt: excerpt, cited_domains: citedDomains, evidence_url: evidenceUrl },
    observation_label: "manual_sample",
    disclaimer: "This is a user-recorded sample, not a measured global answer-engine ranking."
  }, 201);
});

app.get("/api/v1/workspaces/:workspaceId/sites/:siteId/visibility-observations", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  const site = await db.prepare("SELECT id FROM sites WHERE id = ? AND workspace_id = ?")
    .bind(siteId, workspaceId).first<{ id: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);
  const rows = await db.prepare(
    `SELECT id, platform, prompt_text, result_status, answer_excerpt, cited_domains_json,
            evidence_url, observation_method, sampled_at, prompt_set_id, prompt_item_id
     FROM visibility_observations WHERE workspace_id = ? AND site_id = ?
     ORDER BY sampled_at DESC LIMIT 100`
  ).bind(workspaceId, siteId).all();
  return c.json({ observations: rows.results ?? [], measurement: "sampled_manual_observations" });
});

app.get("/api/v1/workspaces/:workspaceId/sites/:siteId/recommendations", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  const rows = await db.prepare(
    `SELECT id, source_type, source_id, category, priority, status, title,
            evidence_json, recommendation, proposed_patch_json, created_by, reviewed_by,
            reviewed_at, created_at, updated_at
     FROM recommendations WHERE workspace_id = ? AND site_id = ?
     ORDER BY CASE priority WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END,
              created_at DESC LIMIT 200`
  ).bind(workspaceId, siteId).all();
  return c.json({ recommendations: rows.results ?? [], apply_policy: "no_live_site_changes" });
});

app.post("/api/v1/workspaces/:workspaceId/sites/:siteId/recommendations", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin", "analyst"].includes(membership.role)) return c.json({ error: "forbidden", message: "Your role cannot create recommendations." }, 403);
  const body = await readJson(c);
  const title = typeof body?.title === "string" ? body.title.trim() : "";
  const recommendation = typeof body?.recommendation === "string" ? body.recommendation.trim() : "";
  const category = typeof body?.category === "string" ? body.category.slice(0, 60) : "general";
  const priority = typeof body?.priority === "string" ? body.priority : "medium";
  if (title.length < 3 || title.length > 180 || recommendation.length < 10 || recommendation.length > 3000 ||
      !["critical", "high", "medium", "low"].includes(priority)) {
    return c.json({ error: "invalid_recommendation", message: "Provide a title, detailed recommendation and supported priority." }, 400);
  }
  const site = await db.prepare("SELECT id FROM sites WHERE id = ? AND workspace_id = ?")
    .bind(siteId, workspaceId).first<{ id: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);
  const evidence = body?.evidence && typeof body.evidence === "object" && !Array.isArray(body.evidence) ? body.evidence : {};
  const id = crypto.randomUUID();
  await db.prepare(
    `INSERT INTO recommendations
      (id, workspace_id, site_id, source_type, category, priority, status, title, evidence_json, recommendation, created_by)
     VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)`
  ).bind(id, workspaceId, siteId, typeof body?.source_type === "string" ? body.source_type.slice(0, 60) : "manual",
    category, priority, title, JSON.stringify(evidence), recommendation, identity.id).run();
  await writeSecurityAuditEvent(db, workspaceId, identity.id, "recommendation.created", "recommendation", id, { category, priority });
  return c.json({ recommendation: { id, title, category, priority, status: "draft", recommendation } }, 201);
});

app.post("/api/v1/workspaces/:workspaceId/sites/:siteId/recommendations/:recommendationId/submit", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const recommendationId = c.req.param("recommendationId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin", "analyst"].includes(membership.role)) return c.json({ error: "forbidden", message: "Your role cannot submit recommendations." }, 403);
  const updated = await db.prepare(
    `UPDATE recommendations SET status = 'pending_approval', updated_at = datetime('now')
     WHERE id = ? AND workspace_id = ? AND site_id = ? AND status = 'draft'`
  ).bind(recommendationId, workspaceId, siteId).run();
  if (!updated.meta.changes) return c.json({ error: "not_found_or_invalid_state", message: "Draft recommendation not found." }, 409);
  await db.prepare(
    "INSERT INTO approval_events (id, recommendation_id, workspace_id, actor_user_id, decision) VALUES (?, ?, ?, ?, 'submitted')"
  ).bind(crypto.randomUUID(), recommendationId, workspaceId, identity.id).run();
  await writeSecurityAuditEvent(db, workspaceId, identity.id, "recommendation.submitted", "recommendation", recommendationId);
  return c.json({ status: "pending_approval" });
});

app.post("/api/v1/workspaces/:workspaceId/sites/:siteId/recommendations/:recommendationId/review", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const recommendationId = c.req.param("recommendationId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin"].includes(membership.role)) return c.json({ error: "forbidden", message: "Only owners and admins can approve recommendations." }, 403);
  const body = await readJson(c);
  const decision = body?.decision === "approved" ? "approved" : body?.decision === "rejected" ? "rejected" : "";
  if (!decision) return c.json({ error: "invalid_decision", message: "Decision must be approved or rejected." }, 400);
  const comment = typeof body?.comment === "string" ? body.comment.trim().slice(0, 1000) : null;
  const updated = await db.prepare(
    `UPDATE recommendations SET status = ?, reviewed_by = ?, reviewed_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ? AND workspace_id = ? AND site_id = ? AND status = 'pending_approval'`
  ).bind(decision, identity.id, recommendationId, workspaceId, siteId).run();
  if (!updated.meta.changes) return c.json({ error: "not_found_or_invalid_state", message: "Pending recommendation not found." }, 409);
  await db.prepare(
    "INSERT INTO approval_events (id, recommendation_id, workspace_id, actor_user_id, decision, comment) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), recommendationId, workspaceId, identity.id, decision, comment).run();
  await writeSecurityAuditEvent(db, workspaceId, identity.id, `recommendation.${decision}`, "recommendation", recommendationId, { comment: !!comment });
  return c.json({ status: decision, applies_to_live_website: false });
});

app.get("/api/v1/workspaces/:workspaceId/sites/:siteId/agents", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  const site = await db.prepare("SELECT id FROM sites WHERE id = ? AND workspace_id = ?")
    .bind(siteId, workspaceId).first<{ id: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);
  return c.json({ agents: agentDefinitions, execution_mode: "deterministic_evidence_aggregation", paid_ai: false });
});

app.post("/api/v1/workspaces/:workspaceId/sites/:siteId/agents/:agentKey/run", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const agentKey = c.req.param("agentKey");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  if (!["owner", "admin", "analyst"].includes(membership.role)) return c.json({ error: "forbidden", message: "Your role cannot start agent runs." }, 403);
  if (!isAgentKey(agentKey)) return c.json({ error: "unknown_agent", message: "This agent module does not exist." }, 404);
  const site = await db.prepare("SELECT id FROM sites WHERE id = ? AND workspace_id = ?")
    .bind(siteId, workspaceId).first<{ id: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);

  const runId = crypto.randomUUID();
  const reserved = await db.prepare(
    `INSERT INTO agent_runs (id, workspace_id, site_id, agent_key, status, created_by, started_at)
     SELECT ?, ?, ?, ?, 'running', ?, datetime('now')
     WHERE (SELECT COUNT(*) FROM agent_runs
            WHERE workspace_id = ? AND created_at >= datetime('now', '-1 day')) < 40
     RETURNING id`
  ).bind(runId, workspaceId, siteId, agentKey, identity.id, workspaceId).first<{ id: string }>();
  if (!reserved) return c.json({ error: "agent_daily_limit", message: "This workspace has reached its 40 agent-run daily limit." }, 429);
  await writeSecurityAuditEvent(db, workspaceId, identity.id, "agent.run_started", "agent_run", runId, { agent_key: agentKey });

  try {
    let output: Record<string, unknown> = {};
    const evidence: Record<string, unknown>[] = [];

    if (agentKey === "technical_seo" || agentKey === "content_intelligence" || agentKey === "indexing" || agentKey === "browser_research" || agentKey === "seo_strategy") {
      const audit = await db.prepare(
        `SELECT id, pages_crawled, issue_count, total_urls, robots_json, summary_json, completed_at
         FROM audit_runs WHERE workspace_id = ? AND site_id = ? AND status = 'completed'
         ORDER BY created_at DESC LIMIT 1`
      ).bind(workspaceId, siteId).first<Record<string, unknown>>();
      if (audit) evidence.push({ type: "audit_run", ...audit });
      if (!audit && ["technical_seo", "content_intelligence", "indexing", "browser_research", "seo_strategy"].includes(agentKey)) {
        output = { message: "A completed technical crawl is required before this module can produce a site-specific summary." };
      } else if (audit) {
        if (agentKey === "technical_seo" || agentKey === "content_intelligence" || agentKey === "browser_research") {
          const grouped = await db.prepare(
            `SELECT severity, COUNT(*) AS count FROM audit_issues WHERE audit_run_id = ? GROUP BY severity`
          ).bind(audit.id).all<{ severity: string; count: number }>();
          output = { pages_crawled: audit.pages_crawled, total_urls: audit.total_urls, issue_count: audit.issue_count, findings_by_severity: grouped.results ?? [] };
        } else if (agentKey === "indexing") {
          const inspection = await db.prepare(
            `SELECT inspection_url, verdict, coverage_state, indexing_state,
                    page_fetch_state, robots_txt_state, last_crawl_time, created_at
             FROM url_inspection_runs
             WHERE workspace_id = ? AND site_id = ? AND verdict IS NOT NULL
             ORDER BY created_at DESC LIMIT 1`
          ).bind(workspaceId, siteId).first<Record<string, unknown>>();
          if (inspection) {
            evidence.push({ type: "google_url_inspection", ...inspection });
            output = {
              robots_observations: audit.robots_json ? JSON.parse(String(audit.robots_json)) : [],
              google_index_status: inspection.verdict,
              latest_inspected_url: inspection.inspection_url,
              indexing_state: inspection.indexing_state,
              data_scope: "google_indexed_version_only"
            };
          } else {
            output = {
              robots_observations: audit.robots_json ? JSON.parse(String(audit.robots_json)) : [],
              indexing_status: "not_measured",
              note: "A crawl or robots result does not prove Google has indexed a URL. Run a Search Console URL Inspection first."
            };
          }
        }
      }
    }

    if (agentKey === "gsc_intelligence" || agentKey === "seo_strategy") {
      const gsc = await db.prepare(
        `SELECT id, property_url, dimension, start_date, end_date, row_count, created_at
         FROM gsc_sync_runs WHERE workspace_id = ? AND site_id = ? AND status = 'completed'
         ORDER BY created_at DESC LIMIT 1`
      ).bind(workspaceId, siteId).first<Record<string, unknown>>();
      if (gsc) {
        evidence.push({ type: "gsc_snapshot", ...gsc });
        const totals = await db.prepare(
          "SELECT SUM(clicks) AS clicks, SUM(impressions) AS impressions FROM gsc_performance_rows WHERE sync_run_id = ?"
        ).bind(gsc.id).first<{ clicks: number | null; impressions: number | null }>();
        output = { ...output, latest_gsc_snapshot: gsc, clicks_in_saved_rows: totals?.clicks ?? 0, impressions_in_saved_rows: totals?.impressions ?? 0, metrics_scope: "saved_rows_only" };
      }
    }

    if (agentKey === "keyword_research") {
      const keywords = await db.prepare(
        `SELECT COUNT(*) AS total, COUNT(DISTINCT search_intent) AS intents
         FROM keyword_observations ko INNER JOIN keyword_projects kp ON kp.id = ko.project_id
         WHERE kp.workspace_id = ? AND kp.site_id = ?`
      ).bind(workspaceId, siteId).first<{ total: number; intents: number }>();
      output = { saved_keyword_count: keywords?.total ?? 0, intent_categories_present: keywords?.intents ?? 0, search_volume: "not_available_without_a_data_provider" };
      if ((keywords?.total ?? 0) > 0) evidence.push({ type: "keyword_observations", count: keywords?.total ?? 0 });
    }

    if (agentKey === "competitor_intelligence") {
      const competitors = await db.prepare(
        "SELECT id, hostname, canonical_url, label FROM competitors WHERE workspace_id = ? AND site_id = ? ORDER BY created_at DESC LIMIT 50"
      ).bind(workspaceId, siteId).all();
      output = { registered_public_competitors: competitors.results ?? [], comparison_metrics: "not_measured_yet" };
      evidence.push({ type: "competitor_registry", count: competitors.results?.length ?? 0 });
    }

    if (agentKey === "geo_intelligence" || agentKey === "aeo" || agentKey === "seo_strategy") {
      const observations = await db.prepare(
        `SELECT platform, result_status, COUNT(*) AS count
         FROM visibility_observations WHERE workspace_id = ? AND site_id = ?
         GROUP BY platform, result_status`
      ).bind(workspaceId, siteId).all();
      if ((observations.results?.length ?? 0) > 0) evidence.push({ type: "visibility_observations", rows: observations.results });
      if (agentKey === "geo_intelligence" || agentKey === "aeo") {
        output = { sampled_observations: observations.results ?? [], measurement: "manual_sampled_not_global_rankings" };
      }
    }

    const needsData = evidence.length === 0 && !["keyword_research", "competitor_intelligence", "geo_intelligence", "aeo"].includes(agentKey);
    const status = needsData ? "needs_data" : "completed";
    const finalOutput = {
      agent: agentKey,
      result_type: "evidence_aggregation",
      status,
      message: needsData ? "No source data is available yet. Complete the required integration or audit first." : "Summary generated from saved WebScope evidence only.",
      output
    };
    await db.prepare(
      "UPDATE agent_runs SET status = ?, output_json = ?, evidence_json = ?, completed_at = datetime('now') WHERE id = ?"
    ).bind(status, JSON.stringify(finalOutput), JSON.stringify(evidence), runId).run();
    return c.json({ run: { id: runId, ...finalOutput, evidence } });
  } catch {
    await db.prepare(
      "UPDATE agent_runs SET status = 'failed', error_code = 'agent_execution_failed', completed_at = datetime('now') WHERE id = ?"
    ).bind(runId).run();
    return c.json({ error: "agent_failed", message: "The agent module could not summarize the available evidence." }, 500);
  }
});

app.get("/api/v1/workspaces/:workspaceId/sites/:siteId/agents/runs", async (c) => {
  const db = getDatabase(c)!;
  const identity = c.get("identity");
  const workspaceId = c.req.param("workspaceId");
  const siteId = c.req.param("siteId");
  const membership = await findMembership(db, workspaceId, identity.id);
  if (!membership) return c.json({ error: "not_found", message: "Workspace not found." }, 404);
  const site = await db.prepare("SELECT id FROM sites WHERE id = ? AND workspace_id = ? LIMIT 1")
    .bind(siteId, workspaceId).first<{ id: string }>();
  if (!site) return c.json({ error: "not_found", message: "Website not found." }, 404);
  const runs = await db.prepare(
    `SELECT id, agent_key, status, output_json, evidence_json, error_code, created_at, completed_at
     FROM agent_runs WHERE workspace_id = ? AND site_id = ?
     ORDER BY created_at DESC LIMIT 30`
  ).bind(workspaceId, siteId).all();
  return c.json({ runs: runs.results ?? [] });
});

app.notFound((c) => c.json({ error: "not_found", message: "The requested API route does not exist." }, 404));


async function runDailyGscSync(env: Bindings): Promise<void> {
  const db = env.DB;
  if (!db || !env.TOKEN_ENCRYPTION_KEY || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return;

  const targets = await db.prepare(
    `SELECT i.workspace_id, i.site_id, i.id AS integration_id,
            i.external_account_ref AS property_url, s.hostname,
            w.owner_user_id AS requested_by
     FROM integrations i
     INNER JOIN sites s ON s.id = i.site_id AND s.workspace_id = i.workspace_id
     INNER JOIN workspaces w ON w.id = i.workspace_id
     WHERE i.provider = 'google-search-console'
       AND i.status = 'connected'
       AND i.external_account_ref IS NOT NULL
     ORDER BY COALESCE(i.last_synced_at, '1970-01-01 00:00:00') ASC
     LIMIT 15`
  ).all<{
    workspace_id: string;
    site_id: string;
    integration_id: string;
    property_url: string;
    hostname: string;
    requested_by: string;
  }>();

  const endDate = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  for (const target of targets.results ?? []) {
    let syncRunId = "";
    try {
      if (!target.requested_by || !isRelatedSearchConsoleProperty(target.hostname, target.property_url)) continue;
      const access = await getGscAccessToken(env, db, target.workspace_id, target.site_id);
      if (!access || access.integration.external_account_ref !== target.property_url) continue;

      await db.prepare(
        "DELETE FROM gsc_sync_runs WHERE site_id = ? AND created_at < datetime('now', '-90 days')"
      ).bind(target.site_id).run();

      syncRunId = crypto.randomUUID();
      const reserved = await db.prepare(
        `INSERT INTO gsc_sync_runs
          (id, workspace_id, site_id, requested_by, property_url, dimension, start_date, end_date, status)
         SELECT ?, ?, ?, ?, ?, 'query', ?, ?, 'running'
         WHERE NOT EXISTS (
           SELECT 1 FROM gsc_sync_runs
           WHERE site_id = ? AND created_at >= datetime('now', '-5 minutes')
         )
         AND (
           SELECT COUNT(*) FROM gsc_sync_runs
           WHERE site_id = ? AND created_at >= datetime('now', '-1 day')
         ) < 4
         RETURNING id`
      ).bind(
        syncRunId, target.workspace_id, target.site_id, target.requested_by,
        target.property_url, startDate, endDate, target.site_id, target.site_id
      ).first<{ id: string }>();
      if (!reserved) continue;

      const endpoint = new URL(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(target.property_url)}/searchAnalytics/query`);
      const providerResponse = await fetch(endpoint.toString(), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${access.accessToken}`,
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify({ startDate, endDate, dimensions: ["query"], rowLimit: 1000 }),
        redirect: "error"
      });

      if (!providerResponse.ok) {
        await db.prepare(
          "UPDATE gsc_sync_runs SET status = 'failed', error_code = ?, completed_at = datetime('now') WHERE id = ?"
        ).bind(providerResponse.status === 429 ? "google_quota_exceeded" : "provider_error", syncRunId).run();
        continue;
      }

      const data = await providerResponse.json() as { rows?: GscSyncRow[] };
      const rows = Array.isArray(data.rows) ? data.rows.slice(0, 1000) : [];
      for (let offset = 0; offset < rows.length; offset += 100) {
        const chunk = rows.slice(offset, offset + 100);
        const statements = await Promise.all(chunk.map(async (row, index) => {
          const keysJson = JSON.stringify(Array.isArray(row.keys) ? row.keys : []);
          const rowKey = await sha256Base64Url(keysJson);
          return db.prepare(
            `INSERT INTO gsc_performance_rows
              (id, sync_run_id, row_key, keys_json, clicks, impressions, ctr, position)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            `${syncRunId}-${offset + index}`, syncRunId, rowKey, keysJson,
            Number.isFinite(row.clicks) ? row.clicks : 0,
            Number.isFinite(row.impressions) ? row.impressions : 0,
            Number.isFinite(row.ctr) ? row.ctr : 0,
            Number.isFinite(row.position) ? row.position : 0
          );
        }));
        await db.batch(statements);
      }

      await db.batch([
        db.prepare(
          "UPDATE gsc_sync_runs SET status = 'completed', row_count = ?, completed_at = datetime('now') WHERE id = ?"
        ).bind(rows.length, syncRunId),
        db.prepare(
          "UPDATE integrations SET last_synced_at = datetime('now') WHERE id = ?"
        ).bind(target.integration_id)
      ]);
    } catch {
      if (syncRunId) {
        await db.prepare(
          "DELETE FROM gsc_performance_rows WHERE sync_run_id = ?"
        ).bind(syncRunId).run();
        await db.prepare(
          "UPDATE gsc_sync_runs SET status = 'failed', error_code = 'scheduled_sync_failed', completed_at = datetime('now') WHERE id = ? AND status = 'running'"
        ).bind(syncRunId).run();
      }
    }
  }
}

async function runDailyMaintenance(env: Bindings): Promise<void> {
  const db = env.DB;
  if (!db) return;
  try {
    await db.batch([
      db.prepare("DELETE FROM security_audit_events WHERE created_at < datetime('now', '-365 days')"),
      db.prepare("DELETE FROM workspace_invitations WHERE expires_at < datetime('now', '-30 days') OR (accepted_at IS NOT NULL AND accepted_at < datetime('now', '-30 days')) OR (revoked_at IS NOT NULL AND revoked_at < datetime('now', '-30 days'))"),
      db.prepare("DELETE FROM oauth_states WHERE expires_at < datetime('now', '-1 day') OR (consumed_at IS NOT NULL AND consumed_at < datetime('now', '-1 day'))"),
      db.prepare("DELETE FROM gsc_sync_runs WHERE created_at < datetime('now', '-90 days')"),
      db.prepare("DELETE FROM url_inspection_runs WHERE created_at < datetime('now', '-90 days')")
    ]);
  } catch (error) {
    console.error("Scheduled WebScope retention cleanup failed", error);
  }
}

app.onError((error, c) => {
  // Avoid returning internal exception details to clients.
  console.error("API request failed", error);
  return c.json({ error: "internal_error", message: "An unexpected error occurred." }, 500);
});

export { app };

export default {
  fetch: app.fetch,
  scheduled(_controller: ScheduledController, env: Bindings, context: ExecutionContext) {
    context.waitUntil(Promise.all([runDailyGscSync(env), runDailyMaintenance(env)]));
  }
};
