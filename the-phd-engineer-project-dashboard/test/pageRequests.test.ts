import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import ts from "typescript";

process.env.PHD_DB_BACKEND = "memory";
const { PROJECT_FIELDS } = await import("../src/lib/projectTexts");

/*
  Every request of a page that writes something, held against the names that its route takes.

  >>> WHY: a route refuses a name that it does not know (#card1797). A page that sends one tells a person "Nothing was done.", and no other test
  would say it before. The compiler knows what a page sends, also when the object is made somewhere else, so it is asked here.

  A request that cannot be read this way fails too. Write it so that it can be read, or add its file to BY_HAND after you have looked.
*/
const ROOT = path.resolve(import.meta.dirname, ".."), API = path.join(ROOT, "src/app/api"), METHODS = ["POST", "PUT", "PATCH", "DELETE"];
/** Looked at by a person: what they send, and that their routes take it. */
const BY_HAND: Record<string, string> = {
  "src/components/ui/uploadImage.ts": "POST /api/uploads with name, project and source",
  "src/components/useUpload.tsx": "the address of the Drive or of Assets, with taken",
  "src/components/PromptTab.tsx": "one of the two parts of the prompt, and its Was",
  "src/components/ForgeVault.tsx": "POST for a new account, PATCH for one that is there",
};

const read = ts.getParsedCommandLineOfConfigFile(path.join(ROOT, "tsconfig.json"), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(String(d.messageText)); } })!;
const program = ts.createProgram(read.fileNames, { ...read.options, noEmit: true }), checker = program.getTypeChecker();
const files = (folder: string) => program.getSourceFiles().filter((f) => f.fileName.startsWith(path.join(ROOT, folder) + "/"));
function walk(node: ts.Node, see: (n: ts.Node) => void) { see(node); ts.forEachChild(node, (n) => walk(n, see)); }
const keys = (type: ts.Type) => checker.getPropertiesOfType(type).map((p) => p.name);

interface Route { at: string[]; method: string; fields: string[] | "any" | null; parts: string[] | null }
/** What each route takes: the names in `readJson` and in `wrongQuery`, also where the method hands the request on. */
function routes(): Route[] {
  return files("src/app/api").filter((f) => f.fileName.endsWith("/route.ts")).flatMap((file) => {
    const made = new Map<string, ts.Node>();
    walk(file, (n) => {
      if (ts.isFunctionDeclaration(n) && n.name) made.set(n.name.text, n);
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) made.set(n.name.text, n.initializer);
    });
    return METHODS.filter((m) => made.has(m)).map((method) => {
      const route: Route = { at: ["api", ...path.relative(API, path.dirname(file.fileName)).split(path.sep).filter(Boolean)], method, fields: null, parts: null }, seen = new Set<string>();
      const look = (name: string) => {
        if (seen.has(name)) return;
        seen.add(name);
        walk(made.get(name)!, (n) => {
          if (ts.isIdentifier(n) && made.has(n.text) && !METHODS.includes(n.text)) look(n.text);
          if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return;
          const names = n.arguments[1];
          // This constant is made from two lists, so its type names none of them.
          if (n.expression.text === "readJson") route.fields = ts.isStringLiteral(names) ? "any" : [...(route.fields ?? []), ...(names.getText() === "PROJECT_FIELDS" ? Object.keys(PROJECT_FIELDS) : keys(checker.getTypeAtLocation(names)))];
          if (n.expression.text === "wrongQuery") route.parts = [...(route.parts ?? []), ...n.arguments.slice(1).map((a) => (a as ts.StringLiteral).text.replace(/=$/, ""))];
        });
      };
      look(method);
      return { ...route, fields: Array.isArray(route.fields) ? [...new Set(route.fields)] : route.fields, parts: route.parts && [...new Set(route.parts)] };
    });
  });
}

const known = (e: ts.Node) => { const s = checker.getSymbolAtLocation(e); return s && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s; };
const parameter = (e?: ts.Node) => { const d = e && ts.isIdentifier(e) ? known(e)?.valueDeclaration : undefined; return d && ts.isParameter(d) ? d : null; };
type Sent = { method?: ts.Node | string; url?: ts.Expression; body?: ts.Expression };
/** `send`, `request` and `fetch`, and each function that hands one of its parameters on to them: its callers count in its place. */
const senders = new Map<ts.Symbol, (args: readonly ts.Expression[]) => Sent>();
function sent(call: ts.CallExpression): Sent | null {
  if (!ts.isIdentifier(call.expression)) return null;
  const symbol = known(call.expression), name = call.expression.text, own = symbol && senders.get(symbol), from = symbol?.declarations?.[0]?.getSourceFile().fileName ?? "";
  if (own) return own(call.arguments);
  if (["send", "request"].includes(name) && /\/components\/(board|auth)\/api\.ts$/.test(from)) return { method: call.arguments[0], url: call.arguments[1], body: call.arguments[2] };
  if (name === "sendFile" && from.endsWith("/components/board/api.ts")) return { method: "POST", url: call.arguments[0] };
  if (name !== "fetch") return null;
  const init = call.arguments[1], of = (what: string) => (init && ts.isObjectLiteralExpression(init) ? init.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText() === what) as ts.PropertyAssignment | undefined : undefined)?.initializer;
  const body = of("body");
  return { method: of("method") ?? "GET", url: call.arguments[0], body: body && ts.isCallExpression(body) ? body.arguments[0] : body };
}
/** The texts that an address can be, with * for what is put in. */
function addresses(e: ts.Expression | undefined, depth = 0): string[] {
  if (!e || depth > 6) return ["*"];
  if (ts.isStringLiteralLike(e)) return [e.text];
  if (ts.isParenthesizedExpression(e)) return addresses(e.expression, depth + 1);
  if (ts.isConditionalExpression(e)) return [...addresses(e.whenTrue, depth + 1), ...addresses(e.whenFalse, depth + 1)];
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) return addresses(e.left, depth + 1).flatMap((a) => addresses(e.right, depth + 1).map((b) => a + b));
  if (ts.isTemplateExpression(e)) return e.templateSpans.reduce((all, s) => all.flatMap((a) => addresses(s.expression, depth + 1).map((m) => a + (/^$|^\/|[?&]/.test(m) ? m : "*") + s.literal.text)), [e.head.text]);
  const made = ts.isIdentifier(e) ? known(e)?.valueDeclaration : undefined;
  return made && ts.isVariableDeclaration(made) && made.initializer ? addresses(made.initializer, depth + 1) : ["*"];
}
/** The names that an object can have, or null when its type does not say it. */
function fields(type: ts.Type): string[] | null {
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) || checker.getIndexInfosOfType(type).length) return null;
  if (!type.isUnion()) return keys(type);
  const all = type.types.filter((t) => !(t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null))).map(fields);
  return all.some((n) => n === null) ? null : [...new Set(all.flat() as string[])];
}

test("no page sends a name that its route does not know", () => {
  // The two files with `send` and `request` themselves are no pages.
  const all = routes(), pages = [...files("src/components").filter((f) => !/\/(board|auth)\/api\.ts$/.test(f.fileName)), ...files("src/app").filter((f) => !f.fileName.startsWith(API)), ...files("src/lib").filter((f) => f.fileName.endsWith("/promptDraft.ts"))];
  for (let round = 0; round < 3; round++) for (const file of pages) walk(file, (n) => {
    const s = ts.isCallExpression(n) ? sent(n) : null, given = s && [s.method, s.url, s.body].map((e) => (typeof e === "string" ? null : parameter(e)));
    const fn = given?.find(Boolean)?.parent as ts.SignatureDeclaration | undefined, named = fn && (fn.name ?? (ts.isVariableDeclaration(fn.parent) ? fn.parent.name : null));
    if (!s || !fn || !named || !ts.isIdentifier(named)) return;
    const pick = <T>(i: number, own: T) => (args: readonly ts.Expression[]) => { const p = given![i]; return p ? args[fn.parameters.indexOf(p)] ?? p.initializer : own; };
    const method = pick(0, s.method), url = pick(1, s.url), body = pick(2, s.body);
    senders.set(checker.getSymbolAtLocation(named)!, (args) => ({ method: method(args), url: url(args) as ts.Expression, body: body(args) as ts.Expression }));
  });

  const wrong: string[] = [], unread = new Set<string>();
  let count = 0;
  for (const file of pages) walk(file, (n) => {
    const s = ts.isCallExpression(n) ? sent(n) : null;
    if (!s || [s.method, s.url, s.body].some((e) => typeof e !== "string" && parameter(e))) return;
    const page = path.relative(ROOT, file.fileName), type = s.method && typeof s.method !== "string" ? checker.getTypeAtLocation(s.method) : null;
    const methods = type ? (type.isUnion() ? type.types : [type]).map((t) => (t as ts.StringLiteralType).value).filter(Boolean) : [s.method as string];
    for (const method of methods.filter((m) => METHODS.includes(m))) for (const address of addresses(s.url)) {
      const [place, query = ""] = address.split("?"), parts = place.split("/").filter(Boolean);
      const route = all.filter((r) => r.method === method && r.at.length === parts.length && r.at.every((p, i) => p.startsWith("[") || p === parts[i])).sort((a, b) => a.at.join().split("[").length - b.at.join().split("[").length)[0];
      const say = (why: string) => `${page}:${file.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${method} ${address}: ${why}`;
      if (!route) { unread.add(page); continue; }
      count++;
      const asked = query.split("&").filter(Boolean).map((p) => p.split("=")[0]);
      if (route.parts && asked.includes("*")) unread.add(page);
      const odd = route.parts ? asked.filter((p) => p !== "*" && !route.parts!.includes(p)) : [];
      if (odd.length) wrong.push(say(`the address has ${odd.join(", ")}, and the route takes ${route.parts!.join(", ")}`));
      // A route that names no fields takes the bytes of a file.
      if (!s.body || s.body.getText() === "undefined" || !route.fields || route.fields === "any") continue;
      const takes = route.fields, names = fields(checker.getTypeAtLocation(s.body));
      if (!names) { unread.add(page); continue; }
      const strange = names.filter((name) => !takes.includes(name));
      if (strange.length) wrong.push(say(`it sends ${strange.join(", ")}, and the route takes ${takes.join(", ")}`));
    }
  });
  assert.deepEqual(wrong, []);
  assert.deepEqual([...unread].filter((page) => !BY_HAND[page]), [], "these requests cannot be read: look at them, and see BY_HAND");
  assert.deepEqual(Object.keys(BY_HAND).filter((page) => !unread.has(page)), [], "these are read now, so they need no line in BY_HAND");
  assert.ok(count > 90, `${count} requests were found`);
});
