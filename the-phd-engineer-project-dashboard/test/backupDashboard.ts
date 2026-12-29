import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import { gzipSync } from "node:zlib";

/*
  One dashboard in a process of its own, for the tests of the restore (#card1353). Two dashboards have two
  databases, two secrets and nothing in common in memory, as two computers have. Where its data is comes from
  the environment, and a secret word it needs comes on the standard input.

      fill FOLDER          makes up a workspace, and writes its backup and its credentials file (passphrase on stdin)
      backup FOLDER        writes the backup of what is there
      small NAME           a workspace with one project of this name and one file, and an owner where people sign in
      read EMAIL           signs in (password on stdin) and says what the app's own routes answer

  It answers with one line of JSON. Not `*.test.ts` on purpose: it only does what a test asks for.
*/

// The hook of test/secLimits.test.ts, to load the proxy.
register(
  "data:text/javascript," + encodeURIComponent(`
    export async function resolve(spec, ctx, next) {
      if (/^next\\/(server|dist\\/.+)$/.test(spec) && !spec.endsWith(".js")) return next(spec + ".js", ctx);
      return next(spec, ctx);
    }`),
  import.meta.url,
);
const SITE = process.env.PHD_PUBLIC_URL!;
const { getDocStore, getObjectStore, getStore } = await import("../src/lib/store");
type RawStore = import("./backupWorkspace").RawStore;
type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

const word = () => readFileSync(0, "utf8").replace(/\n$/, "");

async function writeBackup(folder: string): Promise<string> {
  const { backupArchive } = await import("../src/lib/backup/export");
  const all: Buffer[] = [];
  for await (const chunk of backupArchive({ store: await getStore(), docs: await getDocStore(), objects: getObjectStore(), dashboard: SITE })) all.push(chunk);
  const file = path.join(folder, "phd-backup-2026-12-27.tar.gz");
  writeFileSync(file, gzipSync(Buffer.concat(all)));
  return file;
}

async function fill(folder: string) {
  const { fillWorkspace } = await import("./backupWorkspace");
  const { credentialsFile } = await import("../src/lib/backup/credentials");
  const { secrets, gitTokens, projectId } = await fillWorkspace();
  const store = (await getStore()) as RawStore;
  const [node] = await store.rawReadAfter("drive_nodes", null, 1);
  // The one row that the made-up workspace gives this table becomes a file that the page can open.
  await store.rawWrite("drive_nodes", [{ ...node, kind: "file", name: "one.txt", parent_id: null, object_key: "drive/one.txt", content_type: "text/plain", size: 16 }]);
  const credentials = path.join(folder, "phd-credentials-2026-12-27.txt");
  writeFileSync(credentials, (await credentialsFile(word(), SITE)).file);
  return { backup: await writeBackup(folder), credentials, secrets, gitTokens, projectId };
}

async function small(name: string) {
  const { createUser } = await import("../src/lib/auth/users");
  if (process.env.PHD_AUTH) await createUser({ email: "before@example.com", name: "Bea Before", role: "owner" });
  await (await getStore()).createProject({ name, slug: name.toLowerCase().replace(/\W+/g, "-") });
  await getObjectStore().put("drive/one.txt", `a file of ${name}`);
  await getObjectStore().put(`drive/only-in-${name}.txt`, name);
  return {};
}

async function read(email: string) {
  const { NextRequest } = await import("next/server");
  const { default: proxy } = await import("../src/proxy");
  const { isClaimed } = await import("../src/lib/auth/users");
  const { openCredential } = await import("../src/lib/forgeAuth");
  const routes: [RegExp, () => Promise<unknown>][] = [
    [/^\/api\/auth\/login$/, () => import("../src/app/api/auth/login/route")],
    [/^\/api\/projects$/, () => import("../src/app/api/projects/route")],
    [/^\/api\/projects\/(?<id>[^/]+)$/, () => import("../src/app/api/projects/[id]/route")],
    [/^\/api\/projects\/(?<id>[^/]+)\/docs$/, () => import("../src/app/api/projects/[id]/docs/route")],
    [/^\/api\/projects\/(?<id>[^/]+)\/memory$/, () => import("../src/app/api/projects/[id]/memory/route")],
    [/^\/api\/projects\/(?<id>[^/]+)\/log$/, () => import("../src/app/api/projects/[id]/log/route")],
    [/^\/api\/boards$/, () => import("../src/app/api/boards/route")],
    [/^\/api\/boards\/(?<id>[^/]+)$/, () => import("../src/app/api/boards/[id]/route")],
    [/^\/api\/claude\/sessions$/, () => import("../src/app/api/claude/sessions/route")],
    [/^\/api\/drive$/, () => import("../src/app/api/drive/route")],
    [/^\/api\/drive\/(?<id>[^/]+)\/raw$/, () => import("../src/app/api/drive/[id]/raw/route")],
    [/^\/api\/settings\/forge$/, () => import("../src/app/api/settings/forge/route")],
    [/^\/api\/skills$/, () => import("../src/app/api/skills/route")],
    [/^\/api\/trash$/, () => import("../src/app/api/trash/route")],
  ];
  let cookie = "";
  /** One request, as the browser sends it, through the proxy and on to the route, as in the app. */
  const send = async (method: "GET" | "POST", at: string, body?: unknown): Promise<Response> => {
    const headers = { host: new URL(SITE).host, origin: SITE, "sec-fetch-site": "same-origin", "content-type": "application/json", cookie };
    const sent = { method, body: body === undefined ? undefined : JSON.stringify(body) };
    const passed = await proxy(new NextRequest(`${SITE}${at}`, { ...sent, headers }));
    if (passed.headers.get("x-middleware-next") !== "1") return passed;
    const left = new Headers();
    for (const name of passed.headers.get("x-middleware-override-headers")!.split(",")) left.set(name, passed.headers.get(`x-middleware-request-${name}`)!);
    const { pathname } = new URL(`${SITE}${at}`);
    for (const [is, load] of routes) {
      const m = is.exec(pathname);
      if (m) return ((await load()) as Record<string, Handler>)[method](new Request(`${SITE}${at}`, { ...sent, headers: left }), { params: Promise.resolve({ ...m.groups }) });
    }
    throw new Error(`no route for ${at}`);
  };
  const signedIn = await send("POST", "/api/auth/login", { email, password: word() });
  cookie = signedIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const answers: Record<string, unknown> = {};
  const get = async (at: string) => {
    const res = await send("GET", at), bytes = Buffer.from(await res.arrayBuffer());
    const isJson = res.headers.get("content-type")?.includes("json");
    answers[at] = [res.status, isJson ? JSON.parse(bytes.toString("utf8")) : createHash("sha256").update(bytes).digest("hex")];
    return (answers[at] as [number, never])[1];
  };
  if (signedIn.status === 200) {
    const projects: { id: string }[] = await get("/api/projects");
    for (const { id } of projects) {
      for (const part of ["", "/docs", "/memory", "/log"]) await get(`/api/projects/${id}${part}`);
      const boards: { id: string }[] = await get(`/api/boards?projectId=${id}`);
      for (const b of boards) await get(`/api/boards/${b.id}`);
    }
    for (const at of ["/api/claude/sessions", "/api/drive", "/api/drive/drive_nodes-1/raw", "/api/settings/forge", "/api/skills", "/api/trash"]) await get(at);
  }
  const store = await getStore(), git: Record<string, string | null> = {};
  for (const { id, label } of await store.listForgeCredentials()) git[label] = createHash("sha256").update(openCredential((await store.getForgeCredential(id))!)?.token ?? "").digest("hex");
  return { signedIn: signedIn.status, claimed: await isClaimed(), answers, git };
}

const [what, arg] = process.argv.slice(2);
const said = { fill, backup: async (folder: string) => ({ backup: await writeBackup(folder) }), small, read }[what as "fill"](arg);
process.stdout.write(`${JSON.stringify(await said)}\n`);
process.exit(0);   // not after a connection that is idle
