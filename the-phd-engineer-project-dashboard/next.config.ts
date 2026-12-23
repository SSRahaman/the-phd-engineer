import path from "node:path";
import type { NextConfig } from "next";

/**
 * The folder the build is written to: `.next`, or PHD_BUILD_DIR for a verification build.
 *
 * >>> RULE: never a folder inside `public/`. The build folder holds private output, the key that
 * encrypts what a Server Action closes over included, and everything under `public/` is served
 * to anyone who asks. Next.js up to 16.5.1 served such a build folder as it stood
 * (GHSA-rq6j-fh97-5944, December 2026); the advisory's workaround is to never point the build
 * there. The variable is ours, so the mistake is refused here by name, on any Next.js version.
 */
function buildDir(): string {
  const dir = process.env.PHD_BUILD_DIR || ".next";
  const served = path.resolve(process.cwd(), "public");
  const abs = path.resolve(process.cwd(), dir);
  if (abs === served || abs.startsWith(served + path.sep)) {
    throw new Error(`PHD_BUILD_DIR "${dir}" is inside public/, which is served to everyone. Build output is private: choose a folder beside .next, such as .next-verify.`);
  }
  return dir;
}

const nextConfig: NextConfig = {
  /*
    >>> `standalone` is what makes the container small and the cold start short: Next traces the
    files the server actually needs into `.next/standalone`, and the image copies only that
    (Dockerfile). Without it the image would carry all of node_modules.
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
      >>> WHY off: Next otherwise loads the code of every page and API route (185 of them) the moment
      the server starts. Cloud Run stops a server nobody uses, so when it starts, someone is already
      waiting. On one processor that loading came before their answer: on 23 Dec 2026 the first
      request took 3 to 9 seconds, even when it was for the icon. Now a route is loaded when it is
      first asked for. On a slowed-down Mac that turned 1.4 seconds into 0.25.
    */
    preloadEntriesOnStart: false,

    /*
      >>> The most memory ONE request can make Next hold. For every request the proxy runs on,
      Next keeps its own copy of the body for the route, filled as the bytes arrive and BEFORE the
      proxy has decided anything (next/dist/server/body-streams). Next also holds the proxy's answer
      back until the upload ends — so on its own, even a request the proxy refuses (a 401, a 413)
      kept its body for as long as the client kept the upload open. This number caps that copy; the
      production server's guard (server/bodyGuard.cjs) caps it lower, at the path's own limit. For a
      refused request whose upload is unfinished, the guard ends the body so the answer goes out at
      once, then closes the connection LINGER_MS (500 ms) later; the copy is let go at that close.
      RULE: it must stay ABOVE the largest body any route takes (MAX_UPLOAD_BODY, 32,000,000 bytes,
      lib/auth/policy.ts) by more than one network chunk. Past this cap Next does not refuse: it
      silently cuts the body short. The proxy counts every body, so anything cut here was already
      counted past the route's limit and answered with a clear 413 — never handed on truncated.
      32 MiB (33,554,432 bytes) leaves 1.5 MB of margin and is Cloud Run's own HTTP/1 request
      ceiling, so nothing larger can arrive in production anyway. (It was 40 MB.)
    */
    proxyClientMaxBodySize: 32 * 1024 * 1024,
  },

  /*
    >>> Headers on EVERY response. nosniff: a browser never guesses a script or a page out of a
    response whose type says otherwise. Referrer policy: another site is told our origin, never a
    path (paths carry project and document ids). No framing: no other site can put our pages in a
    frame and trick a click (nothing in the app frames itself, so DENY costs nothing).
    >>> RESTRICTION: Content-Security-Policy is set here on PAGES only (everything outside /api/).
    A CSP set here REPLACES a route's own CSP: Next adds a route handler's header only when the
    config has not set that header already (next/dist/server/send-response). Routes that serve
    stored bytes (uploads, Drive files, icons, assets) set a sandboxing CSP (lib/contentType.ts),
    and a page CSP here would silently drop it.
    >>> RULE: so every route that serves stored bytes must stay under /api/, where this config sets
    no CSP. A new byte route outside /api/ would lose its sandbox. test/secLimits2.test.ts walks
    every route in src/app: none under /api/ gets a CSP from here, and none outside /api/ sets its
    own. API responses are kept out of frames by X-Frame-Options instead, which no route sets.
  */
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
      {
        source: "/((?!api/).*)",
        headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }],
      },
    ];
  },

  /*
    >>> A verification build MUST NOT write into the folder a running `next dev` is reading from —
    it clobbers the dev server's module cache mid-flight. Build somewhere else while the app is up:

        PHD_BUILD_DIR=.next-verify npx next build
  */
  distDir: buildDir(),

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
