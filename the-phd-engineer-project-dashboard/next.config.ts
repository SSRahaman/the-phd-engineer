import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /*
    >>> `node:sqlite` must NOT be listed in serverExternalPackages. It is a Node BUILT-IN, and that
    option is for npm packages: naming a builtin there sends it through Turbopack's external-module
    loader, which resolves with `require()` — undefined inside an ESM server chunk. The result is
    the app answering every request with

        Failed to load external module node:sqlite: ReferenceError: require is not defined

    the moment anything in the module graph is re-evaluated (a hot reload of a store file was
    enough). Next resolves `node:` builtins natively, and `import "server-only"` already keeps the
    adapters out of the client bundle, so nothing here needs the escape hatch.

    Real npm drivers (pg, mysql2, mongodb, MinIO, GCS) DO belong in this list when they land.
  */
  serverExternalPackages: ["node:sqlite"],

  /*
    >>> A verification build MUST NOT write into the folder a running `next dev` is reading from.
    Doing so clobbers the dev server's module cache mid-flight — it starts answering every request
    with "Failed to load external module node:sqlite: require is not defined" and only a restart
    brings it back. Set PHD_BUILD_DIR to build somewhere else while the app stays up:

        PHD_BUILD_DIR=.next-verify npx next build
  */
  distDir: process.env.PHD_BUILD_DIR || ".next",

  /*
    >>> An icon inserted into a note, doc or card is SAVED as markup carrying its URL. The
    architecture primitives were served from /api/flow/icon/{code} until the mind-map canvas was
    removed and the route moved to /api/icon-catalog/primitive/{code}. Content written before the
    move still names the old path, and nothing rewrites stored documents — so the old path must
    keep answering forever, or every icon already in someone's notes becomes a broken image.
  */
  async redirects() {
    return [
      { source: "/api/flow/icon/:code", destination: "/api/icon-catalog/primitive/:code", permanent: true },
    ];
  },
};

export default nextConfig;
