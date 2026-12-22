import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

/*
  A HEAD request must never start a stream that nobody reads.

  >>> WHY this test exists: Next answers a HEAD on a route that only exports GET by running GET
  and discarding the body. A GET that PUSHES (Server-Sent Events, a timer, a subscription) keeps
  producing into a stream nobody drains, so memory grows for as long as the producer lives. That
  was an unauthenticated denial of service in every Next.js 16 release up to 16.5.1
  (GHSA-88fg-wmqf-r2vf, patched in 16.5.2). The upgrade fixes the framework; the explicit HEAD
  keeps the route safe whatever the framework does, and this test keeps the next streaming route
  from forgetting it.
*/

const API = path.join("src", "app", "api");

function routeFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) routeFiles(full, out);
    else if (name === "route.ts") out.push(full);
  }
  return out;
}

/** A route pushes when it answers as an event stream: the producer does not wait for the reader. */
const pushes = (src: string) => /text\/event-stream/.test(src);
const exportsHead = (src: string) => /^export\s+(async\s+)?function\s+HEAD\b|^export\s+const\s+HEAD\b/m.test(src);

test("every route that streams from a push source exports its own HEAD", () => {
  const streaming = routeFiles(API).filter((f) => pushes(readFileSync(f, "utf8")));
  assert.ok(streaming.some((f) => f.endsWith(path.join("live", "route.ts"))), "the live feed is the known case; if it moved, this test must follow it");
  for (const f of streaming) assert.ok(exportsHead(readFileSync(f, "utf8")), `${f} streams events but has no HEAD handler`);
});

test("HEAD on the live feed has the feed's headers, no body, and subscribes to nothing", async () => {
  const { liveListenerCount } = await import("../src/lib/live");
  const route = await import("../src/app/api/live/route");
  const before = liveListenerCount();
  const res = route.HEAD();
  assert.equal(res.status, 200);
  assert.equal(res.body, null, "a HEAD answer carries no body");
  assert.match(res.headers.get("content-type") ?? "", /^text\/event-stream/);
  assert.equal(liveListenerCount(), before, "a HEAD must not subscribe to the feed");
});

test("the dashboard revision is opaque, stable within a deployment and absent locally", async () => {
  const { dashboardRevision } = await import("../src/lib/runtime");
  const previous = process.env.K_REVISION;
  try {
    delete process.env.K_REVISION;
    assert.equal(dashboardRevision(), null);
    process.env.K_REVISION = "test-00001-abc";
    const first = dashboardRevision();
    assert.match(first ?? "", /^[a-f0-9]{20}$/);
    assert.equal(dashboardRevision(), first);
    process.env.K_REVISION = "test-00002-def";
    assert.notEqual(dashboardRevision(), first);
  } finally {
    if (previous === undefined) delete process.env.K_REVISION;
    else process.env.K_REVISION = previous;
  }
});

test("the installed Next.js is at or above the release that patched the December 2026 advisories", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { dependencies: Record<string, string> };
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8")) as { packages: Record<string, { version: string }> };
  const at = (v: string) => v.split(".").map((n) => Number.parseInt(n, 10));
  const atLeast = (v: string, min: string) => { const a = at(v), b = at(min); for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i]; } return true; };
  // 16.5.2 is the first 16.x release with the fixes (nextjs.org, December 2026 Security Release).
  assert.ok(atLeast(pkg.dependencies.next, "16.5.2"), `package.json pins next ${pkg.dependencies.next}`);
  assert.ok(atLeast(lock.packages["node_modules/next"].version, "16.5.2"), "the lockfile installs an unpatched next");
  assert.equal(pkg.dependencies.next, lock.packages["node_modules/next"].version, "package.json and the lockfile name different versions of next");
});

/*
  >>> WHY the build folder is checked: it holds private build output, the key that encrypts what a
  Server Action closes over included. A build folder inside `public/` is served to anyone
  (GHSA-rq6j-fh97-5944, December 2026; its workaround is "do not set distDir inside public/").
  PHD_BUILD_DIR is ours, so next.config.ts refuses that mistake by name.
*/
function loadConfig(buildDir: string | undefined) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.PHD_BUILD_DIR;
  if (buildDir !== undefined) env.PHD_BUILD_DIR = buildDir;
  return spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "-e",
    "import('./next.config.ts').then((m) => console.log('distDir=' + m.default.distDir))"], { env, encoding: "utf8" });
}

test("the build folder: the default and a sibling folder load, a folder inside public/ is refused", () => {
  assert.match(loadConfig(undefined).stdout, /^distDir=\.next$/m);
  assert.match(loadConfig(".next-verify").stdout, /^distDir=\.next-verify$/m);
  for (const bad of ["public", "public/build", "./public/../public/x", path.join(process.cwd(), "public", "x")]) {
    const r = loadConfig(bad);
    assert.notEqual(r.status, 0, `PHD_BUILD_DIR=${bad} was accepted`);
    assert.match(r.stderr, /PHD_BUILD_DIR .* is inside public\//, bad);
  }
});
