import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The storage adapters (node:sqlite today; pg / mysql2 / mongodb / MinIO / GCS
  // when the setup wizard lands) are server-only and required at runtime — keep
  // them out of the client bundle and Next's tracing.
  serverExternalPackages: ["node:sqlite"],
};

export default nextConfig;
