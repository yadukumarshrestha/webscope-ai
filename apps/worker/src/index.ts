import { Hono } from "hono";
import { cors } from "hono/cors";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { isRelatedSearchConsoleProperty, isValidGscDate } from "./gsc-utils";
import { extractHtmlPageSignals, isSameHostnamePage } from "./crawl-utils";
import { analyzeHtmlSnapshot } from "@webscope/core";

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
  return !!env.CLOUDFLARE_ACCOUNT_ID?.trim() && !!env.BROWSER_RUN_API_TOKEN?.trim();
}

async function browserRunRequest<T>(
  env: Bindings,
  path: string,
  init: RequestInit = {}
): Promise<BrowserRunApiResponse<T>> {
  if (!browserRunConfigured(env)) throw new Error("browser_run_not_configured");
  const url = new URL(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID!)}/browser-run/${path.replace(/^\\/+/, "")}`);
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

  const issueTotal = issueStatements.length;
  const robots = Array.isArray(result.robots) ? result.robots.slice(0, 50) : [];
  const totalUrls = Number.isFinite(result.total) ? Math.min(Number(result.total), pageLimit) : records.length;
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

app.notFound((c) => c.json({ error: "not_found", message: "The requested API route does not exist." }, 404));

app.onError((error, c) => {
  // Avoid returning internal exception details to clients.
  console.error("API request failed", error);
  return c.json({ error: "internal_error", message: "An unexpected error occurred." }, 500);
});

export default app;
