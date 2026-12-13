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
};

export default nextConfig;
