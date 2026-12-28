import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ReactElement, ReactNode } from "react";

/*
  A screen without a browser: `load` bundles components, and `shown` runs one in the real React, inside one that draws nothing.
  A test looks through the elements it gives, calls what a click calls, and answers for the server. A component inside is only an
  element with its props. To see that one too, name it in `open`.
  >>> RULE: how it looks and where the keyboard is cannot be seen here. That needs a browser. What a component does with a control can:
  a test gives the `ref` of the element a `control()`, as React gives it the real one.
*/

// ── a stand-in for the page ──
class Ports { port1: { onmessage?: () => void } = {}; port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.()) }; }
const nothing = { addEventListener() {}, removeEventListener() {} };
/** The messages at the corner of the screen. */
export const told: string[] = [];
const page = { ...nothing, nodeType: 9, hidden: false, activeElement: null, defaultView: null, querySelector: () => null, documentElement: { style: {} } };
const box = { ...nothing, nodeType: 1, nodeName: "DIV", tagName: "DIV", textContent: "", ownerDocument: page };
const kept = new Map<string, string>();
Object.assign(globalThis, {
  ...nothing, document: page, location: new URL("http://localhost/"), window: globalThis, MessageChannel: Ports, MutationObserver: class { observe() {} disconnect() {} },
  HTMLElement: class {}, HTMLIFrameElement: class {}, IS_REACT_ACT_ENVIRONMENT: true,
  localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k), key: (i: number) => [...kept.keys()][i] ?? null, get length() { return kept.size; } },
  dispatchEvent: (e: CustomEvent<{ msg?: string }>) => { if (e.detail?.msg) told.push(e.detail.msg); return true; },
});

// ── a stand-in for the server ──
type Body = Record<string, unknown>;
export const server: {
  /** What the page has saved, or tried to. */
  sent: { method: string; url: string; body: Body }[];
  /** What a GET of this address gives. Any other gives an empty list. */
  lists: Record<string, unknown>;
  /** The answer to a save. `null`: the line broke. */
  answer: (method: string, url: string, body: Body) => Response | null | Promise<Response | null>;
} = { sent: [], lists: {}, answer: () => null };
export const refuse = (error: string, status = 413) => Response.json({ error }, { status });
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  if (method === "GET") return Response.json(server.lists[url] ?? []);
  const body = init?.body ? JSON.parse(String(init.body)) as Body : {};
  server.sent.push({ method, url, body });
  return await server.answer(method, url, body) ?? Promise.reject(new TypeError("Failed to fetch"));
}) as typeof fetch;
/** Before each test: an empty browser, and a server that takes everything. */
export function fresh() { told.length = 0; kept.clear(); Object.assign(server, { sent: [], lists: {}, answer: () => Response.json({ ok: true }) }); }

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the props of whatever element a test looks at
export type El = ReactElement<Record<string, any>>;
type Part = (props: never) => ReactNode;
let ui: { act(fn: () => unknown): Promise<void>; show(box: object, part: Part, props: object, open: (el: El) => boolean, onDrawn: (now: ReactNode) => void): Promise<() => Promise<void>> };
/** `parts`: the name of each component and its module, such as `{ Lane: "@/components/board/Lane" }`. Once for each test file. */
export async function load<Name extends string>(parts: Record<Name, string>): Promise<Record<Name, Part>> {
  const { build } = await import("esbuild");
  const out = await build({
    stdin: {
      contents: `
        import { act, createElement } from "react";
        import { createRoot } from "react-dom/client";
        import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
        import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
        import { RuntimeProvider } from "@/components/RuntimeProvider";
        const router = { push() {}, replace() {}, refresh() {}, prefetch() {}, back() {}, forward() {} };
        export { act };
        ${Object.entries(parts).map(([name, from]) => `export { ${name} } from ${JSON.stringify(from)};`).join("\n")}
        const Inner = ({ el, onDrawn }) => { onDrawn(el.type(el.props)); return null; };
        export async function show(box, part, props, open, onDrawn) {
          const root = createRoot(box);
          const Probe = () => {
            const now = part(props);
            if (now && open(now)) return createElement(Inner, { key: now.key, el: now, onDrawn });
            onDrawn(now);
            return null;
          };
          const inApp = createElement(AppRouterContext.Provider, { value: router }, createElement(SearchParamsContext.Provider, { value: new URLSearchParams(location.search) }, createElement(Probe)));
          await act(async () => root.render(createElement(RuntimeProvider, { value: { authRequired: false, live: false, user: null } }, inApp)));
          return () => act(async () => root.unmount());
        }`,
      resolveDir: path.resolve(import.meta.dirname, ".."), loader: "tsx",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", logLevel: "silent", define: { "process.env.NODE_ENV": '"development"' },
  });
  const dir = mkdtempSync(path.join(os.tmpdir(), "phd-screen-")), file = path.join(dir, "ui.cjs");
  try {
    writeFileSync(file, out.outputFiles[0].text);
    return ui = createRequire(import.meta.url)(file);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Every element of a tree, also those in a prop such as `actions`. */
export function every(node: unknown): El[] {
  if (Array.isArray(node)) return node.flatMap(every);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const el = node as El;
  return [el, ...Object.values(el.props ?? {}).flatMap(every)];
}
const settle = () => ui.act(async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); });
/** `open`: when the component gives this element and nothing else, what is inside it is shown. */
export async function shown(part: Part, props: object, open: (el: El) => boolean = () => false) {
  let now: ReactNode = null;
  const leave = await ui.show({ ...box }, part, props, open, (drawn) => { now = drawn; });
  await settle();
  const find = (is: (el: El) => boolean) => every(now).find(is);
  const get = (is: (el: El) => boolean, what: string) => find(is) ?? assert.fail(`${what} is not on the page`);
  /** One thing a person does, and what the server answers to it. */
  const go = async (does: () => unknown) => { await ui.act(async () => { void does(); }); await settle(); };
  /** The same for something that answers whether it was saved. */
  const says = async (does: () => unknown) => { let said: unknown; await go(async () => { said = await does(); }); return said; };
  /** All words of the page that are no prop. */
  const words = () => every(now).flatMap((el) => el.props.children).filter((c) => typeof c === "string" || typeof c === "number").join(" ").replace(/\s+/g, " ");
  return { find, get, go, says, words, leave };
}
export const saying = (words: string) => (el: El) => el.type === "button" && [el.props.children].flat().some((c) => typeof c === "string" && c.trim() === words);
export const labelled = (label: string) => (el: El) => el.props["aria-label"] === label || el.props.label === label || el.props.ariaLabel === label;
export const typing = (value: string) => ({ target: { value } });
/** A control for the `ref` of an element. It has the keyboard of the page when it is given it. */
export function control() { const el = { focus() { on.keyboard = el; }, contains: (other: unknown) => other === el, matches: () => false }; return el; }
/** Who has the keyboard, in the stand-in for the page. */
export const on = { get keyboard() { return page.activeElement as unknown; }, set keyboard(el: unknown) { (page as { activeElement: unknown }).activeElement = el; } };
export const key = (name: string) => ({ key: name, preventDefault() {}, stopPropagation() {}, currentTarget: { blur() {}, focus() {}, value: "" } });
