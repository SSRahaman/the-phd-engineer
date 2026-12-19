/**
 * Framework rules (§4.2), run after the definitions on the same text: routes, pages, components,
 * hooks, API endpoints, IPC channels, Frappe's whitelisted methods, form events, hooks.py keys and
 * the dotted-path strings that link Frappe's JavaScript to its Python.
 *
 * Each rule is one function `(f) => void` over a context `f` that can add a definition
 * (`f.def(name, kind, line, end, sig)`, flag bit 2 set, exported), change a definition's kind
 * (`f.retype(def, kind)`), and add a reference (`f.ref(name, line, { member, string, to })`).
 *
 * >>> RULE (§4.2, §15.3): every name made from a string must pass `FW_NAME_RE` with the per-kind
 * token limits (`validDefName(name, kind, true)`): a route is `METHOD /path`, a layout page
 * `layout /path`, a DocType up to 6 words. Any other string is ignored, so free text from a
 * repository never becomes a name.
 * >>> RULE: rules read the comment-free text (`nocom`), so a route in a comment is not a route.
 */
import { FLAG, validDefName, validRefName } from "../engine/index.mjs";

const STR = String.raw`(["'\`])((?:(?!\1)[^\\\n]|\\.)*)\1`;
const JS_LIKE = new Set(["typescript", "tsx", "javascript", "vue", "svelte", "astro"]);
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const upper = (m) => { const u = String(m).toUpperCase(); return u === "ALL" || u === "USE" || u === "ANY" || u === "MATCH" || u === "ROUTE" || u === "REQUEST" || u === "HANDLEFUNC" || u === "HANDLE" ? "ANY" : u === "DEL" ? "DELETE" : u; };
const joinUrl = (...parts) => {
  const p = parts.filter((x) => x !== null && x !== undefined && x !== "").map((x) => String(x).replace(/^\/+|\/+$/g, "")).filter(Boolean).join("/");
  return "/" + p;
};
const camel = (s) => String(s).split(/[_-]/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("");
const isTsx = (rel) => /\.(tsx|jsx)$/.test(rel) || /\.js$/.test(rel);

/** Segments of a file-system route below `marker` (`app`, `pages`, `src/routes`, `src/pages`). */
function routeSegments(rel, marker) {
  const parts = rel.split("/");
  let at = -1;
  const m = marker.split("/");
  for (let i = parts.length - m.length - 1; i >= 0; i--) if (m.every((x, k) => parts[i + k] === x)) { at = i + m.length; break; }
  if (at < 0) return null;
  return parts.slice(at);
}
const urlOf = (segs) => joinUrl(...segs.filter((s) => !/^\(.*\)$/.test(s) && !s.startsWith("@")));

// ---- the rules -------------------------------------------------------------------------------------

/** Next.js app and pages routers, middleware, server actions (§4.2 Next.js). */
function nextjs(f) {
  if (!f.project.deps.has("next") || !JS_LIKE.has(f.lang)) return;
  const app = routeSegments(f.rel, "app");
  const base = f.rel.split("/").pop();
  if (app) {
    const dir = app.slice(0, -1);
    if (/^route\.(ts|js|mjs|tsx|jsx)$/.test(base)) {
      for (const d of f.defs) if (METHODS.includes(d.name) && d.flags & FLAG.EXPORTED && !d.framework) f.def(`${d.name} ${urlOf(dir)}`, "route", d.line, d.end, d.sig);
    } else if (/^page\.(tsx|jsx|ts|js)$/.test(base)) {
      const line = f.lineOfRe(/^\s*export\s+default\b/m) ?? 1;
      f.def(urlOf(dir), "page", line, f.lastLine, "export default page");
    } else if (/^layout\.(tsx|jsx|ts|js)$/.test(base)) {
      const line = f.lineOfRe(/^\s*export\s+default\b/m) ?? 1;
      f.def(`layout ${urlOf(dir)}`, "page", line, f.lastLine, "export default layout");
    }
  }
  const pages = routeSegments(f.rel, "pages");
  if (pages && !app) {
    const segs = [...pages.slice(0, -1), base.replace(/\.(tsx|jsx|ts|js)$/, "")].filter((s) => s !== "index");
    if (!segs.some((s) => s.startsWith("_"))) {
      const line = f.lineOfRe(/^\s*export\s+default\b/m) ?? 1;
      if (segs[0] === "api") f.def(`ANY ${joinUrl(...segs)}`, "route", line, f.lastLine, "API route");
      else f.def(joinUrl(...segs), "page", line, f.lastLine, "page");
    }
  }
  if (/^(src\/)?middleware\.(ts|js)$/.test(f.rel)) f.def("ANY middleware", "route", 1, f.lastLine, "middleware");
  if (/^\s*["']use server["']/.test(f.nocom)) for (const d of f.defs) if (d.kind === "function" && d.flags & FLAG.EXPORTED) f.retype(d, "api");
}

/** React and React Native: components and hooks (§4.2). */
function react(f) {
  if (!JS_LIKE.has(f.lang)) return;
  for (const d of f.defs) {
    if (d.framework || (d.kind !== "function" && d.kind !== "constant" && d.kind !== "variable")) continue;
    if (/^use[A-Z]\w*$/.test(d.name)) {
      // a hook function, or a hook made by a factory (`defineStore("id", …)`, `create(…)`)
      const value = d.kind !== "function" ? f.ctx.lines[d.line - 1].slice(f.ctx.lines[d.line - 1].indexOf(d.name) + d.name.length) : "";
      if (d.kind === "function" || /^\s*(?::[^=]+)?=\s*[A-Za-z_$][\w$.]*\s*[(<]/.test(value)) f.retype(d, "hook");
      continue;
    }
    if (!/^[A-Z][A-Za-z0-9]*$/.test(d.name) || !isTsx(f.rel)) continue;
    if (/<[A-Za-z][\w.:-]*[\s/>]|<>/.test(f.codeRange(d.line, d.end))) f.retype(d, "component");
  }
}

/** Frappe: whitelisted methods, hooks.py, form events, dotted strings, DocType references (§4.2). */
function frappe(f) {
  const app = f.project.frappe;
  if (f.lang === "python") {
    const dotted = app ? f.dottedModule() : null;
    // module-level functions only: a whitelisted controller method is called by `frm.call`, not by path
    for (const m of f.nocom.matchAll(/^@frappe\.whitelist\(([^)\n]*)\)[ \t]*\n(?:@[^\n]*\n)*(?:async[ \t]+)?def[ \t]+([A-Za-z_]\w*)/gm)) {
      const line = f.lineOf(m.index + m[0].lastIndexOf(m[2]));
      const def = f.defs.find((d) => d.line === line && d.name === m[2]);
      if (!dotted) continue;
      const guest = /allow_guest\s*=\s*True/.test(m[1]);
      f.def(`${dotted}.${m[2]}`, "api", line, def ? def.end : line, (def ? def.sig : `def ${m[2]}`) + (guest ? "  # allow_guest=True" : ""));
    }
    if (app && /(^|\/)hooks\.py$/.test(f.rel)) {
      for (const m of f.nocom.matchAll(/^([A-Za-z_]\w*)[ \t]*=(?!=)/gm)) {
        const line = f.lineOf(m.index);
        const old = f.defs.find((d) => d.line === line && d.name === m[1]);
        if (old) f.drop(old);
        f.def(m[1], "config", line, old ? old.end : line, `${m[1]} = …`);
      }
      for (const m of f.nocom.matchAll(new RegExp(STR, "g"))) f.dotted(m[2], f.lineOf(m.index));
    }
    for (const m of f.nocom.matchAll(/\bfrappe\.(?:get_attr|enqueue|call)\(\s*(?:method\s*=\s*)?(["'])([\w.]+)\1/g)) f.dotted(m[2], f.lineOf(m.index));
    for (const m of f.nocom.matchAll(/\benqueue\([^)\n]*?method\s*=\s*(["'])([\w.]+)\1/g)) f.dotted(m[2], f.lineOf(m.index));
  }
  if (f.lang === "text" && /(^|\/)patches\.txt$/.test(f.rel)) {
    // each line names a patch module; Frappe runs its `execute()`
    f.text.split("\n").forEach((l, i) => { const t = l.trim(); if (/^[A-Za-z_][\w.]+$/.test(t)) f.dotted(`${t}.execute`, i + 1); });
  }
  if (JS_LIKE.has(f.lang)) {
    for (const m of f.nocom.matchAll(/\bfrappe\.(?:call|xcall)\(\s*(["'])([\w.]+)\1/g)) f.dotted(m[2], f.lineOf(m.index));
    for (const m of f.nocom.matchAll(/\bmethod\s*:\s*(["'])([\w.]+)\1/g)) f.dotted(m[2], f.lineOf(m.index));
    // frm.call("m") calls a method of the DocType's own controller, the .py beside this .js
    const controller = /\/doctype\/([^/]+)\/\1\.js$/.test(f.rel) ? f.rel.replace(/\.js$/, ".py") : null;
    if (controller) for (const m of f.nocom.matchAll(/\bfrm\.call\(\s*(?:\{\s*method\s*:\s*)?(["'])(\w+)\1/g)) f.ref(m[2], f.lineOf(m.index), { member: true, string: true, to: [controller] });
    for (const m of f.nocom.matchAll(/\bfrappe\.ui\.form\.on\(\s*(["'])([^"'\n]+)\1\s*,\s*\{/g)) {
      const dt = m[2];
      const open = m.index + m[0].length - 1;
      const close = f.ctx.st.braceClose.get(open);
      if (close === undefined) continue;
      const depth = f.ctx.st.depthAtLine[f.lineOf(open) - 1] + 1;
      const body = f.nocom.slice(open + 1, close);
      for (const k of body.matchAll(/(^|[,{]\s*|\n[ \t]*)([A-Za-z_]\w*)\s*(?::\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>)|\([^)]*\)\s*\{)/g)) {
        const at = open + 1 + k.index + k[0].indexOf(k[2]);
        const line = f.lineOf(at);
        if (f.ctx.st.depthAtLine[line - 1] > depth) continue;
        f.def(`${dt}.${k[2]}`, "event", line, line, `frappe.ui.form.on("${dt}") ${k[2]}`);
      }
    }
  }
  if (f.lang === "python" || JS_LIKE.has(f.lang)) {
    for (const m of f.nocom.matchAll(/\bfrappe\.(?:get_doc|new_doc|get_all|get_list|get_cached_doc|get_meta|get_value|get_single|db\.get_value|db\.get_all|db\.get_list|db\.exists|db\.set_value|db\.count|db\.get_single_value|client\.get_list|db\.get_doc)\(\s*(["'])([^"'\n]{1,140})\1/g)) f.doctypeRef(m[2], f.lineOf(m.index));
    for (const m of f.nocom.matchAll(/(["'])doctype\1\s*:\s*(["'])([^"'\n]{1,140})\2/g)) f.doctypeRef(m[3], f.lineOf(m.index));
  }
}

/** Electron IPC (§4.1 Electron). */
function electron(f) {
  if (!JS_LIKE.has(f.lang)) return;
  for (const m of f.nocom.matchAll(/\bipcMain\.(?:handle|handleOnce|on|once)\(\s*(["'`])([^"'`\n]+)\1/g)) f.def(m[2], "ipc", f.lineOf(m.index), f.lineOf(m.index), `ipcMain channel ${m[2]}`);
  for (const m of f.nocom.matchAll(/\bipcRenderer\.(?:invoke|send|sendSync|on|once)\(\s*(["'`])([^"'`\n]+)\1/g)) f.ref(m[2], f.lineOf(m.index), { string: true });
  for (const m of f.nocom.matchAll(/\bcontextBridge\.exposeInMainWorld\(\s*(["'])([A-Za-z_$][\w$]*)\1/g)) f.def(`window.${m[2]}`, "variable", f.lineOf(m.index), f.lineOf(m.index), `contextBridge.exposeInMainWorld ${m[2]}`);
}

/** Express, Fastify, Koa, Hono, NestJS (§4.1 Node back-ends). */
function nodeRoutes(f) {
  if (!JS_LIKE.has(f.lang)) return;
  const recv = /^(?:app|api|server|router|routes?|r|fastify|hono|koa|instance|\w*Router|\w*router)$/;
  for (const m of f.nocom.matchAll(/\b([A-Za-z_$][\w$]*)\.(get|post|put|patch|delete|del|all|use|head|options)\(\s*(["'`])(\/[^"'`\n]*)\3\s*(?:,\s*(?:[A-Za-z_$][\w$]*\s*,\s*)*([A-Za-z_$][\w$.]*)\s*[,)])?/g)) {
    if (!recv.test(m[1])) continue;
    const line = f.lineOf(m.index);
    f.def(`${upper(m[2])} ${m[4]}`, "route", line, line, `${m[1]}.${m[2]} ${m[4]}`);
    if (m[5]) f.handler(m[5], line);
  }
  for (const m of f.nocom.matchAll(/\.route\(\s*\{([^}]*)\}/g)) {
    const method = /method\s*:\s*(["'])(\w+)\1/.exec(m[1]);
    const url = /(?:url|path)\s*:\s*(["'])(\/[^"'\n]*)\1/.exec(m[1]);
    if (method && url) f.def(`${upper(method[2])} ${url[2]}`, "route", f.lineOf(m.index), f.lineOf(m.index), `route ${url[2]}`);
  }
  let prefix = null;
  const marks = [...f.nocom.matchAll(/@Controller\(\s*(?:(["'])([^"'\n]*)\1)?\s*\)|@(Get|Post|Put|Patch|Delete|All|Head|Options)\(\s*(?:(["'])([^"'\n]*)\4)?\s*\)/g)];
  for (const m of marks) {
    if (m[0].startsWith("@Controller")) { prefix = m[2] ?? ""; continue; }
    if (prefix === null) continue;
    const line = f.lineOf(m.index);
    f.def(`${upper(m[3])} ${joinUrl(prefix, m[5] ?? "")}`, "route", line, line, `${m[0]}`);
  }
}

/** Angular: components with their selectors, router entries (§4.1 Angular). */
function angular(f) {
  if (f.lang !== "typescript") return;
  for (const m of f.nocom.matchAll(/@Component\(\s*\{([\s\S]*?)\}\s*\)\s*(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/g)) {
    const cls = f.defs.find((d) => d.name === m[2] && d.kind === "class");
    if (cls) f.retype(cls, "component");
    const sel = /selector\s*:\s*(["'])([\w-]+)\1/.exec(m[1]);
    if (sel) f.def(sel[2], "component", f.lineOf(m.index + m[0].indexOf(sel[0])), cls ? cls.end : f.lineOf(m.index), `selector ${sel[2]} → ${m[2]}`);
  }
  for (const m of f.nocom.matchAll(/\{\s*path\s*:\s*(["'])([^"'\n]*)\1\s*,\s*component\s*:\s*([A-Z]\w*)/g)) {
    const line = f.lineOf(m.index);
    f.def(`ANY ${joinUrl(m[2])}`, "route", line, line, `path ${m[2]}`);
    f.ref(m[3], line, {});
  }
}

/** Flask, FastAPI, Litestar decorators; Django `path()`; `__all__` (§4.1 Python). */
function python(f) {
  if (f.lang !== "python") return;
  for (const m of f.nocom.matchAll(/^[ \t]*@(\w+)\.(route|get|post|put|patch|delete|api_route|websocket)\(\s*(["'])([^"'\n]*)\3([^\n]*)/gm)) {
    const line = f.lineOf(m.index);
    const methods = m[2] === "route" || m[2] === "api_route" ? (/methods\s*=\s*\[([^\]]*)\]/.exec(m[5])?.[1].match(/\w+/g) ?? ["GET"]) : m[2] === "websocket" ? ["GET"] : [m[2]];
    for (const meth of methods) f.def(`${upper(meth)} ${joinUrl(m[4])}`, "route", line, line, `@${m[1]}.${m[2]} ${m[4]}`);
  }
  for (const m of f.nocom.matchAll(/^[ \t]*@(get|post|put|patch|delete)\(\s*(?:path\s*=\s*)?(["'])([^"'\n]*)\2/gm)) f.def(`${upper(m[1])} ${joinUrl(m[3])}`, "route", f.lineOf(m.index), f.lineOf(m.index), `@${m[1]} ${m[3]}`);
  for (const m of f.nocom.matchAll(/\b(?:re_)?path\(\s*r?(["'])([^"'\n]*)\1\s*,\s*([\w.]+)/g)) {
    const line = f.lineOf(m.index);
    f.def(`ANY ${joinUrl(m[2])}`, "route", line, line, `path ${m[2]}`);
    f.handler(m[3].replace(/\.as_view$/, ""), line);
  }
  const all = /^__all__\s*=\s*[[(]([^\])]*)[\])]/m.exec(f.nocom);
  if (all) {
    const names = new Set([...all[1].matchAll(/(["'])(\w+)\1/g)].map((x) => x[2]));
    for (const d of f.defs) if (d.parent < 0) d.flags = names.has(d.name) ? d.flags | FLAG.EXPORTED : d.flags & ~FLAG.EXPORTED;
  }
}

/** Spring routes, Android activities and fragments (§4.1 Java, Kotlin). */
function jvm(f) {
  if (f.lang !== "java" && f.lang !== "kotlin") return;
  const base = /@RequestMapping\(\s*(?:(?:value|path)\s*=\s*)?(["'])([^"'\n]*)\1[^)]*\)\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:public\s+|open\s+|final\s+|abstract\s+)*class\b/.exec(f.nocom);
  const prefix = base ? base[2] : "";
  for (const m of f.nocom.matchAll(/^[ \t]+@(Get|Post|Put|Delete|Patch|Request)Mapping(?:\(\s*(?:(?:value|path)\s*=\s*)?(?:(["'])([^"'\n]*)\2)?[^)\n]*\))?/gm)) {
    const method = m[1] === "Request" ? (/method\s*=\s*RequestMethod\.(\w+)/.exec(m[0])?.[1] ?? "ANY") : m[1];
    f.def(`${upper(method)} ${joinUrl(prefix, m[3] ?? "")}`, "route", f.lineOf(m.index), f.lineOf(m.index), m[0].trim());
  }
  for (const m of f.nocom.matchAll(/\bclass\s+(\w+)[^{\n]*?(?:extends|:)\s*(?:[\w.]+\.)?(?:AppCompat|Fragment)?(?:Activity|Fragment|ComponentActivity)\b/g)) {
    const d = f.defs.find((x) => x.name === m[1] && x.kind === "class");
    if (d) f.retype(d, "component");
  }
  if (f.lang === "kotlin") {
    for (const m of f.nocom.matchAll(/@Composable\b[^\n]*\n(?:[ \t]*@[^\n]*\n)*[ \t]*(?:(?:private|internal|public)[ \t]+)?fun[ \t]+([A-Za-z_]\w*)/g)) {
      const d = f.defs.find((x) => x.name === m[1] && (x.kind === "function" || x.kind === "method"));
      if (d) f.retype(d, "component");
    }
    for (const m of f.nocom.matchAll(/^[ \t]*(get|post|put|patch|delete|route)\(\s*"([^"\n]+)"\s*\)\s*\{/gm)) f.def(`${upper(m[1])} ${joinUrl(m[2])}`, "route", f.lineOf(m.index), f.lineOf(m.index), `${m[1]}("${m[2]}")`);
  }
}

/** Go: net/http, gin, echo, chi (§4.1 Go). */
function go(f) {
  if (f.lang !== "go") return;
  for (const m of f.nocom.matchAll(/\b\w+\.(HandleFunc|Handle)\(\s*"([^"\n]+)"\s*,\s*([\w.]+)/g)) {
    const pat = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/\S*)$/.exec(m[2]);
    const line = f.lineOf(m.index);
    f.def(pat ? `${pat[1]} ${pat[2]}` : `ANY ${m[2]}`, "route", line, line, `${m[1]} ${m[2]}`);
    f.handler(m[3], line);
  }
  for (const m of f.nocom.matchAll(/\b\w+\.(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|Any|Get|Post|Put|Patch|Delete|Head|Options)\(\s*"(\/[^"\n]*)"\s*,\s*(?:[\w.]+\s*,\s*)*([\w.]+)\s*\)/g)) {
    const line = f.lineOf(m.index);
    f.def(`${upper(m[1])} ${m[2]}`, "route", line, line, `${m[1]} ${m[2]}`);
    f.handler(m[3], line);
  }
}

/** Laravel routes, WordPress hooks (§4.1 PHP). */
function php(f) {
  if (f.lang !== "php") return;
  for (const m of f.nocom.matchAll(/Route::(get|post|put|patch|delete|any|options)\(\s*(["'])([^"'\n]*)\2\s*(?:,\s*(?:\[\s*([\w\\]+)::class\s*,\s*(["'])(\w+)\5\s*\]|(["'])([\w\\]+)@(\w+)\7))?/g)) {
    const line = f.lineOf(m.index);
    f.def(`${upper(m[1])} ${joinUrl(m[3])}`, "route", line, line, `Route::${m[1]} ${m[3]}`);
    const cls = m[4] || m[8];
    const act = m[6] || m[9];
    if (cls) f.ref(cls.split("\\").pop(), line, {});
    if (act) f.ref(act, line, { member: true });
  }
  for (const m of f.nocom.matchAll(/\badd_(?:action|filter)\(\s*(["'])[^"'\n]+\1\s*,\s*(["'])(\w+)\2/g)) f.ref(m[3], f.lineOf(m.index), {});
}

/** Rails `config/routes.rb` (§4.1 Ruby). */
function ruby(f) {
  if (f.lang !== "ruby" || !/(^|\/)config\/routes\.rb$/.test(f.rel)) return;
  for (const m of f.nocom.matchAll(/^[ \t]*(get|post|put|patch|delete|match)[ \t]+(["'])([^"'\n]+)\2(?:[^\n]*?to:[ \t]*(["'])(\w+)#(\w+)\4)?/gm)) {
    const line = f.lineOf(m.index);
    f.def(`${upper(m[1])} ${joinUrl(m[3])}`, "route", line, line, `${m[1]} ${m[3]}`);
    if (m[5]) { f.ref(`${camel(m[5])}Controller`, line, {}); f.ref(m[6], line, { member: true }); }
  }
  for (const m of f.nocom.matchAll(/^[ \t]*resources?[ \t]+:(\w+)/gm)) {
    const line = f.lineOf(m.index);
    f.def(`ANY /${m[1]}`, "route", line, line, `resources :${m[1]}`);
    f.ref(`${camel(m[1])}Controller`, line, {});
  }
}

/** ASP.NET attribute routes and minimal APIs (§4.1 C#). */
function csharp(f) {
  if (f.lang !== "c_sharp") return;
  const base = /\[Route\(\s*"([^"\n]*)"\s*\)\][\s\S]{0,400}?\bclass\s+(\w+)/.exec(f.nocom);
  const prefix = base ? base[1].replace(/\[controller\]/g, (base[2] || "").replace(/Controller$/, "").toLowerCase()) : "";
  for (const m of f.nocom.matchAll(/\[Http(Get|Post|Put|Delete|Patch)(?:\(\s*"([^"\n]*)"\s*\))?\]/g)) f.def(`${upper(m[1])} ${joinUrl(prefix, m[2] ?? "")}`, "route", f.lineOf(m.index), f.lineOf(m.index), m[0]);
  for (const m of f.nocom.matchAll(/\.Map(Get|Post|Put|Delete|Patch)\(\s*"([^"\n]+)"/g)) f.def(`${upper(m[1])} ${joinUrl(m[2])}`, "route", f.lineOf(m.index), f.lineOf(m.index), `Map${m[1]} ${m[2]}`);
}

/** Flutter widgets and go_router; SwiftUI views (§4.1 Flutter, Swift). */
function mobile(f) {
  if (f.lang === "dart") {
    for (const m of f.nocom.matchAll(/\bclass\s+(\w+)\s+extends\s+(?:StatelessWidget|StatefulWidget|State<[^>\n]*>|ConsumerWidget|HookWidget|ConsumerStatefulWidget)\b/g)) {
      const d = f.defs.find((x) => x.name === m[1] && x.kind === "class");
      if (d) f.retype(d, "component");
    }
    for (const m of f.nocom.matchAll(/\bGoRoute\(\s*(?:[^()]*?)path\s*:\s*(["'])([^"'\n]+)\1/g)) f.def(`ANY ${joinUrl(m[2])}`, "route", f.lineOf(m.index), f.lineOf(m.index), `GoRoute ${m[2]}`);
  }
  if (f.lang === "swift") {
    for (const m of f.nocom.matchAll(/\bstruct\s+(\w+)\s*:\s*(?:[\w, ]*?)\bView\b/g)) {
      const d = f.defs.find((x) => x.name === m[1] && x.kind === "struct");
      if (d) f.retype(d, "component");
    }
  }
}

/** axum, actix-web, Tauri commands (§4.1 Rust). */
function rust(f) {
  if (f.lang !== "rust") return;
  for (const m of f.nocom.matchAll(/\.route\(\s*"(\/[^"\n]*)"\s*,\s*(get|post|put|patch|delete|any)\(\s*([\w:]+)\s*\)/g)) {
    const line = f.lineOf(m.index);
    f.def(`${upper(m[2])} ${m[1]}`, "route", line, line, `route ${m[1]}`);
    f.handler(m[3].split("::").pop(), line);
  }
  for (const m of f.nocom.matchAll(/#\[(get|post|put|patch|delete)\(\s*"(\/[^"\n]*)"/g)) f.def(`${upper(m[1])} ${m[2]}`, "route", f.lineOf(m.index), f.lineOf(m.index), `#[${m[1]}("${m[2]}")]`);
  for (const m of f.nocom.matchAll(/#\[tauri::command[^\]\n]*\][ \t]*\n(?:[ \t]*#\[[^\n]*\n)*[ \t]*(?:pub[ \t]+)?(?:async[ \t]+)?fn[ \t]+([A-Za-z_]\w*)/g)) {
    const d = f.defs.find((x) => x.name === m[1] && (x.kind === "function" || x.kind === "method"));
    if (d) f.retype(d, "api");
  }
}

/** SvelteKit routes and pages, Astro pages and endpoints (§4.1). */
function fileRoutes(f) {
  const base = f.rel.split("/").pop();
  const sk = routeSegments(f.rel, "src/routes");
  if (sk) {
    const dir = sk.slice(0, -1);
    if (/^\+server\.(ts|js)$/.test(base)) for (const d of f.defs) if (METHODS.includes(d.name) && d.flags & FLAG.EXPORTED && !d.framework) f.def(`${d.name} ${urlOf(dir)}`, "route", d.line, d.end, d.sig);
    if (base === "+page.svelte") f.def(urlOf(dir), "page", 1, f.lastLine, "+page.svelte");
    if (base === "+layout.svelte") f.def(`layout ${urlOf(dir)}`, "page", 1, f.lastLine, "+layout.svelte");
  }
  const astro = routeSegments(f.rel, "src/pages");
  if (astro && f.lang === "astro") {
    const segs = [...astro.slice(0, -1), base.replace(/\.astro$/, "")].filter((s) => s !== "index");
    f.def(joinUrl(...segs), "page", 1, f.lastLine, base);
  }
  if (astro && /\.(ts|js)$/.test(base) && f.project.deps.has("astro")) {
    const segs = [...astro.slice(0, -1), base.replace(/\.(ts|js)$/, "")].filter((s) => s !== "index");
    for (const d of f.defs) if (METHODS.includes(d.name) && d.flags & FLAG.EXPORTED && !d.framework) f.def(`${d.name} ${joinUrl(...segs)}`, "route", d.line, d.end, d.sig);
  }
}

export const RULES = Object.freeze({ nextjs, react, frappe, electron, nodeRoutes, angular, python, jvm, go, php, ruby, csharp, mobile, rust, fileRoutes });

/**
 * Run every framework rule over one file.
 * @param {object} ctx the extractor's context (masks, lines, structure) — or a light one for
 *   files with no code structure (`patches.txt`)
 * @param {{ defs: object[], refs: Map<string, object>, dotted: Array<[string, number]> }} out
 *   what the extractor found; rules add to it in place
 * @param {{ deps: Set<string>, frappe: { app: string, dir: string } | null }} project
 */
export function applyFrameworks(ctx, out, project) {
  const lineStarts = ctx.lineStarts;
  const f = {
    ctx, project, lang: ctx.lang, rel: ctx.rel, text: ctx.text, nocom: ctx.nocom ?? ctx.text,
    defs: out.defs, lastLine: Math.max(1, ctx.lines.length),
    lineOf: (off) => ctx.lineOf(off) + 1,
    lineOfRe: (re) => { const m = re.exec(ctx.nocom ?? ctx.text); return m ? ctx.lineOf(m.index + (m[0].length - m[0].trimStart().length)) + 1 : null; },
    codeRange: (a, b) => (ctx.code ?? ctx.text).slice(lineStarts[a - 1] ?? 0, (lineStarts[b] ?? ctx.text.length + 1) - 1),
    def(name, kind, line, end, sig) {
      if (!validDefName(name, kind, true)) return null;
      if (out.defs.some((d) => d.framework && d.name === name && d.kind === kind && d.line === line)) return null;
      const d = { name, kind, line, end: Math.max(line, end), parent: -1, flags: FLAG.FRAMEWORK | FLAG.EXPORTED, doc: null, sig: String(sig ?? "").slice(0, 180), framework: true };
      out.defs.push(d);
      return d;
    },
    retype(d, kind) {
      if (!validDefName(d.name, kind, true)) return;
      d.kind = kind;
      d.flags |= FLAG.FRAMEWORK;
    },
    drop(d) { const i = out.defs.indexOf(d); if (i >= 0) out.defs.splice(i, 1); },
    ref(name, line, { member = false, string = false, to = null } = {}) {
      if (!validRefName(name)) return;
      let e = out.refs.get(name);
      if (!e) { e = { bare: 0, member: 0, lines: [] }; out.refs.set(name, e); }
      if (member) e.member++; else e.bare++;
      if (e.lines.length < 20 && !e.lines.includes(line)) e.lines.push(line);
      if (string) { e.pin = true; if (to) e.to = [...new Set([...(e.to || []), ...to])]; }
    },
    /** A handler named by a route: `h`, `views.index`, `Controller.method`. */
    handler(expr, line) {
      const parts = String(expr).split(".");
      f.ref(parts.pop(), line, {});
    },
    /** A dotted path (`app.module.func`, §4.2), resolved to a module file at build time. */
    dotted(s, line) {
      if (/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*){2,}$/.test(s) && s.length <= 200) out.dotted.push([s, line]);
    },
    /** A DocType name in a string: a pinned reference to the `doctype` definition. */
    doctypeRef(name, line) {
      const n = String(name).trim();
      if (n && n.split(" ").length <= 6) f.ref(n, line, { string: true });
    },
    /** This Python file's dotted module path inside its Frappe app (`app.module.file`). */
    dottedModule() {
      const app = project.frappe;
      if (!app) return null;
      const top = app.dir.includes("/") ? app.dir.slice(0, app.dir.lastIndexOf("/") + 1) : "";
      if (!ctx.rel.startsWith(top) || !ctx.rel.startsWith(app.dir + "/")) return null;
      return ctx.rel.slice(top.length).replace(/\.py$/, "").replace(/\/__init__$/, "").split("/").join(".");
    },
  };
  for (const rule of Object.values(RULES)) {
    try { rule(f); } catch { /* one rule's failure never loses the file's other definitions */ }
  }
}
