/** What Code shows of a bench that has no app of one's own yet: its index is there and holds nothing (#card1659). */
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
interface Shown { framework: string; fileCount: number; leftOut?: string[] }
/* The page as it is drawn first, before a list has arrived. Its address comes from the test and not from a browser. */
const draw = await (async () => {
  const { build } = await import("esbuild");
  const out = await build({
    stdin: {
      contents: `
        import { createElement } from "react";
        import { renderToStaticMarkup } from "react-dom/server";
        import { CodeTab } from "@/components/project/CodeTab";
        export const draw = (sub, { framework, fileCount, leftOut }) => { globalThis.openTab = sub;
          const project = { id: "p1", framework, frappeApp: null, indexedAt: "2026-12-27T10:00:00.000Z", dirTree: { name: "frappe-bench", path: "", size: 0, files: fileCount, children: [] }, libraries: [], techStack: [], features: [] };
          return renderToStaticMarkup(createElement(CodeTab, { project, index: { fileCount, at: project.indexedAt, deviceName: "Laptop", leftOut }, hasRust: false, onChanged() {} })); };`,
      resolveDir: root, loader: "tsx", sourcefile: "code.tsx",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "stubs", setup(b) {
      b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: "address", namespace: "stub" }));
      b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: `module.exports = { useSearchParams: () => new URLSearchParams({ sub: globalThis.openTab }), useRouter: () => ({}), usePathname: () => "/" };`, loader: "js" }));
    } }],
  });
  const dir = mkdtempSync(path.join(os.tmpdir(), "phd-code-"));
  try {
    writeFileSync(path.join(dir, "ui.cjs"), out.outputFiles[0].text);
    return (createRequire(import.meta.url)(path.join(dir, "ui.cjs")) as { draw(sub: string, shown: Shown): string }).draw;
  } finally { rmSync(dir, { recursive: true, force: true }); }
})();

test("a very large project says on each list of the index what is not in it (#card1801)", () => {
  const leftOut = ["The index names 24 of 31 features and 500 of 812 documents", ".phd-features.json: entry 2 (Billing) has no list, so it is not in the index"];
  const says = (sub: string, more: object = { leftOut }) => /<p class="hint">(This is not the whole project[^<]*)</.exec(draw(sub, { framework: "nextjs", fileCount: 9, ...more }))?.[1];
  for (const sub of ["features", "stack", "directory"]) {
    assert.equal(says(sub), `This is not the whole project. ${leftOut.join(". ")}.`, sub);
    assert.equal(says(sub, {}), undefined, `${sub} of a project that is whole`);
  }
  assert.equal(says("git"), undefined, "Git has a report of its own");
  assert.match(readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8"), /^\.hint, \.field-hint \{[^}]*overflow-wrap: break-word;/m, "a long path stays inside the page of a phone");
});

test("a bench with stock apps only says what to do next, and never to run phd index once more", () => {
  const says = (sub: string, shown: Shown) => draw(sub, shown).includes("No app of your own was found in this bench.");
  for (const sub of ["features", "directory"]) {
    assert.ok(says(sub, { framework: "frappe", fileCount: 0 }), sub);
    assert.ok(!says(sub, { framework: "frappe", fileCount: 4 }), `${sub} of a bench with an app`);
    assert.ok(!says(sub, { framework: "nextjs", fileCount: 0 }), `${sub} of a project that is no bench`);
  }
  assert.match(draw("features", { framework: "frappe", fileCount: 0 }), /bench\u00a0new-app/);
});
