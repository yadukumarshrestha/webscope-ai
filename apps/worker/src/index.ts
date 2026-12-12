import { Hono } from "hono";
import { cors } from "hono/cors";

type Bindings = {
  DB?: D1Database;
  APP_ENV: string;
};

const app = new Hono<{ Bindings: Bindings }>();

app.use("/api/*", cors({
  origin: (origin) => origin && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) ? origin : "",
  allowMethods: ["GET", "POST", "OPTIONS"],
  allowHeaders: ["Content-Type", "Authorization"],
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
  version: "0.1.0",
  status: "foundation",
  policy: "read-only"
}));

app.notFound((c) => c.json({ error: "not_found", message: "The requested API route does not exist." }, 404));

app.onError((error, c) => {
  // Avoid returning internal exception details to clients.
  console.error("API request failed", error);
  return c.json({ error: "internal_error", message: "An unexpected error occurred." }, 500);
});

export default app;
