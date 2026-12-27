/** Settings → Files: an owner chooses the days, a member sees them and is told beforehand who can change them. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const draw = await (async () => {
  const { build } = await import("esbuild");
  const stubs: Record<string, string> = {
    "next/navigation": `module.exports = { useSearchParams: () => new URLSearchParams("tab=files"), useRouter: () => ({}), usePathname: () => "/settings" };`,
    "./ui/useFetched": `module.exports = { useFetched: (url) => ({ data: url === "/api/files/settings" ? { settings: { attachmentRetentionDays: 30, binRetentionDays: 14 }, lastRun: null } : undefined, failed: null, reload() {}, setData() {} }) };`,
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
