import { describe, expect, it } from "vitest";
import app from "./index";

describe("Worker API security boundary", () => {
  it("keeps the health endpoint public and minimal", async () => {
    const response = await app.request("/api/health", { method: "GET" }, { APP_ENV: "test" });
    expect(response.status).toBe(200);
    const body = await response.json() as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.service).toBe("webscope-ai-api");
    expect(body).not.toHaveProperty("database");
    expect(body).not.toHaveProperty("identity");
  });

  it("fails closed for protected routes when Cloudflare Access is not configured", async () => {
    const response = await app.request("/api/v1/me", { method: "GET" }, { APP_ENV: "test" });
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: "authentication_not_configured"
    });
  });

  it("does not accept an arbitrary Access team hostname", async () => {
    const response = await app.request(
      "/api/v1/workspaces",
      { method: "GET" },
      { APP_ENV: "test", CF_ACCESS_TEAM_DOMAIN: "attacker.example", CF_ACCESS_AUD: "aud" }
    );
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: "authentication_not_configured"
    });
  });
});
