import { Hono } from "hono";
import { cors } from "hono/cors";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

type Bindings = {
  DB?: D1Database;
  APP_ENV?: string;
  DASHBOARD_ORIGIN?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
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
    `SELECT id, hostname, canonical_url, label, verification_status, created_at
     FROM sites WHERE workspace_id = ? ORDER BY created_at DESC`
  ).bind(workspaceId).all<SiteSummary>();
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
        hostname === "localhost" || hostname.endsWith(".localhost") ||
        hostname.endsWith(".local") || hostname.endsWith(".internal")) {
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
  try {
    await db.prepare(
      "INSERT INTO sites (id, workspace_id, hostname, canonical_url, label) VALUES (?, ?, ?, ?, ?)"
    ).bind(siteId, workspaceId, hostname, canonicalUrl, label).run();
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed: sites.workspace_id, sites.hostname")) {
      return c.json({ error: "site_already_registered", message: "This hostname is already registered in the workspace." }, 409);
    }
    throw error;
  }

  return c.json({
    site: { id: siteId, hostname, canonical_url: canonicalUrl, label, verification_status: "unverified" }
  }, 201);
});

app.notFound((c) => c.json({ error: "not_found", message: "The requested API route does not exist." }, 404));

app.onError((error, c) => {
  // Avoid returning internal exception details to clients.
  console.error("API request failed", error);
  return c.json({ error: "internal_error", message: "An unexpected error occurred." }, 500);
});

export default app;
