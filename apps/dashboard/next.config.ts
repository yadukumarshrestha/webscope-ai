import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // The dashboard currently has no server-only routes or runtime rendering.
  // Export static assets for Cloudflare Pages; the API stays on a separate Worker.
  output: "export",
  transpilePackages: ["@webscope/core"]
};

export default nextConfig;
