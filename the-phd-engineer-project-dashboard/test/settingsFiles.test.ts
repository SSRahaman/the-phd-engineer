/** Settings as an owner and as a member: who can change how long files are kept, what the page of a member does not ask for, and the folders and indexes on the Cloud tab. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { CloudStatus } from "../src/lib/cloudStatus";

const root = path.resolve(import.meta.dirname, "..");
const draw = await (async () => {
  const { build } = await import("esbuild");
  const stubs: Record<string, string> = {
    "next/navigation": `module.exports = { useSearchParams: () => new URLSearchParams("tab=" + globalThis.shown.tab), useRouter: () => ({}), usePathname: () => "/settings" };`,
    "./ui/useFetched": `module.exports = { useFetched: (url) => (url && globalThis.shown.asked.push(url), { data: url === "/api/files/settings" ? { settings: { attachmentRetentionDays: 30, binRetentionDays: 14 }, lastRun: null } : url === "/api/cloud/status" ? globalThis.shown.cloud : undefined, failed: null, reload() {}, setData() {} }) };`,
  };
  const out = await build({
    stdin: {
      contents: `
        import { createElement } from "react";
        import { renderToStaticMarkup } from "react-dom/server";
        import { RuntimeProvider } from "@/components/RuntimeProvider";
        import { SettingsView } from "@/components/SettingsView";
        export const draw = (role) => renderToStaticMarkup(createElement(RuntimeProvider, { value: { authRequired: role !== null, user: role && { id: "u", name: "Sam", email: null, role } } }, createElement(SettingsView)));`,
      resolveDir: root, loader: "tsx", sourcefile: "settings.tsx",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "stubs", setup(b) {
      b.onResolve({ filter: /^(next\/navigation|\.\/ui\/useFetched)$/ }, (a) => ({ path: a.path, namespace: "stub" }));
      b.onLoad({ filter: /.*/, namespace: "stub" }, (a) => ({ contents: stubs[a.path], loader: "js" }));
    } }],
  });
  const dir = mkdtempSync(path.join(os.tmpdir(), "phd-settings-"));
  try {
    writeFileSync(path.join(dir, "ui.cjs"), out.outputFiles[0].text);
    return (createRequire(import.meta.url)(path.join(dir, "ui.cjs")) as { draw(role: "owner" | "member" | null): string }).draw;
  } finally { rmSync(dir, { recursive: true, force: true }); }
})();

/** What the stand-ins of the page hear: the tab in the address, and each address that the page asks for. */
const shown = { tab: "files", asked: [] as string[], cloud: undefined as CloudStatus | undefined };
Object.assign(globalThis, { shown });

test("a member sees how long files are kept, and only an owner gets the fields and Save", () => {
  // A member could fill in both numbers, and only the answer to Save said that an owner is needed.
  for (const role of ["owner", "member", null] as const) {
    const page = draw(role), fields = [...page.matchAll(/<input[^>]*>/g)].map((m) => m[0]);
    assert.deepEqual(fields.map((f) => /value="(\d+)"/.exec(f)?.[1]), ["30", "14"], String(role));
    const member = role === "member";
    assert.deepEqual(fields.map((f) => f.includes("disabled")), [member, member], String(role));
    assert.equal(/<button type="submit"[^>]*>Save</.test(page), !member, String(role));
    assert.equal(page.includes("Only an owner can change how long files are kept."), member, String(role));
  }
});

test("the page of a member asks for nothing that only an owner may read", () => {
  // Each visit left refused requests in the browser's console, and the answer was known before.
  shown.tab = "git";
  const asks = (role: "owner" | "member" | null) => { shown.asked = []; const page = draw(role); return { page, asked: shown.asked.filter((u) => /cloud|forge/.test(u)) }; };
  for (const role of ["owner", null] as const) {
    const { page, asked } = asks(role);
    assert.deepEqual(asked, ["/api/cloud/status", "/api/settings/forge?projects=1"], String(role));
    assert.ok(page.includes(">Cloud<"), String(role));
  }
  const { page, asked } = asks("member");
  assert.deepEqual(asked, []);
  assert.ok(page.includes("Only an owner can manage Git credentials."));
  assert.ok(!page.includes(">Cloud<") && !page.includes(">Backup<"));
});

test("the Cloud tab calls a folder present, empty or unknown, and never missing", () => {
  // "2 folders missing." stood here in the colour of a warning, and nothing was wrong (#card1917). The line above it: cloudFolders.test.ts.
  shown.tab = "cloud";
  const look = (folders: CloudStatus["bucket"]["folders"]) => {
    shown.cloud = {
      ok: true, at: "2026-12-29T03:00:00.000Z", mode: "hosted", checks: [], indexes: { declared: [], missing: [] },
      database: { backend: "firestore", project: "demo", databaseId: "(default)", prefix: "phd", emulator: false, file: null, schema: null },
      bucket: { backend: "gcs", name: "demo-files", prefix: null, folders },
    };
    try {
      const page = draw("owner");
      return {
        rows: [...page.matchAll(/<td data-label="State">.*?dot-(\w+)".*?status-label">([^<]+)</g)].map((m) => `${m[1]} ${m[2]}`),
        note: page.includes("An empty folder appears in the storage by itself with its first file."),
      };
    } finally { shown.cloud = undefined; }
  };
  const folder = (prefix: string, present: boolean | null, emptied?: true) => ({ prefix, holds: "files of a test", present, ...(emptied && { emptied }) });
  assert.deepEqual(look([folder("drive/", true), folder("skills/staging/", false, true)]), { rows: ["ok Present", "muted Empty"], note: false });
  assert.deepEqual(look([folder("drive/", false), folder("skills/staging/", false, true)]), { rows: ["muted Empty", "muted Empty"], note: true });
  assert.deepEqual(look([folder("drive/", null), folder("skills/staging/", null, true)]), { rows: ["muted Unknown", "muted Unknown"], note: false });
});

test("the Cloud tab says what to do about a missing index in the words of its own check", () => {
  // It named the deploy script on every kind of server, and called an index missing that was still being built (#card1918).
  shown.tab = "cloud";
  const fix = "A new index takes a few minutes to build. If this persists: do what this server needs.";
  shown.cloud = {
    ok: true, at: "2026-12-29T03:00:00.000Z", mode: "hosted", indexes: { declared: ["cards (project, rank)"], missing: ["cards (project, rank)"] },
    checks: [{ id: "indexes", label: "Indexes", state: "warn", detail: "1 of 1 composite indexes are missing or still building.", fix }],
    database: { backend: "firestore", project: "demo", databaseId: "(default)", prefix: "phd", emulator: false, file: null, schema: null },
    bucket: { backend: "gcs", name: "demo-files", prefix: null, folders: [] },
  };
  try {
    const page = draw("owner");
    assert.ok(page.includes(`Missing or still being built. ${fix}`), page.slice(-900));
    assert.ok(!page.includes("deploy.sh"));
    assert.ok(page.includes("1 declared, 1 missing"));
    // The time was over after the first of these questions, so there is no line whose words it could use. The note ended after "built.".
    shown.cloud = { ...shown.cloud, checks: [] };
    assert.ok(draw("owner").includes("Missing or still being built. There was no time left to ask for all of them. Press Create folders above."));
    // Nobody could ask the database. "0 missing" stood here, beside the line that says so (#card2011).
    shown.cloud = { ...shown.cloud, checks: [], indexes: { ...shown.cloud.indexes, missing: null } };
    const unasked = draw("owner");
    assert.ok(unasked.includes("1 declared, not checked"), unasked.slice(-900));
    assert.ok(!unasked.includes("Missing or still being built."));
  } finally { shown.cloud = undefined; }
});
