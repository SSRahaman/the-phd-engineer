import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /*
    >>> `standalone` is what makes the container small and the cold start short: Next traces the
    files the server actually needs into `.next/standalone`, and the image copies only that
    (deploy/Dockerfile). Without it the image would carry all of node_modules.
  */
  output: "standalone",

  /*
    >>> The Google SDKs are loaded by Node at runtime, never bundled. They pick transports and
    load `.proto` files by path at runtime; bundling them breaks gRPC in ways that only show up
    in production. `google-auth-library` is shared by both, so it is external too.
  */
  serverExternalPackages: ["@google-cloud/firestore", "@google-cloud/storage", "google-auth-library"],

  experimental: {
    /*
      >>> The request proxy (src/proxy.ts) buffers a body before the route sees it, and Next caps
      that buffer at 10 MB by default — a larger upload would reach the route TRUNCATED, not
      rejected. 40 MB clears the app's own 32 MB upload limit (lib/auth/policy.ts), which is the
      one that answers with a clear 413.
    */
    proxyClientMaxBodySize: "40mb",
  },

  /*
    >>> A verification build MUST NOT write into the folder a running `next dev` is reading from —
    it clobbers the dev server's module cache mid-flight. Build somewhere else while the app is up:

        PHD_BUILD_DIR=.next-verify npx next build
  */
  distDir: process.env.PHD_BUILD_DIR || ".next",

  /*
    >>> An icon inserted into a note, doc or card is SAVED as markup carrying its URL. The
    architecture primitives were once served from /api/flow/icon/{code}; content written back then
    still names that path, and nothing rewrites stored documents — so it must keep answering, or
    every icon already in someone's notes becomes a broken image.
  */
  async redirects() {
    return [
      { source: "/api/flow/icon/:code", destination: "/api/icon-catalog/primitive/:code", permanent: true },
    ];
  },
};

export default nextConfig;
