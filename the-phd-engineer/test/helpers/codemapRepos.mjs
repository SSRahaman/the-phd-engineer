/**
 * Fixture repositories for the code-map tests: one per §4.1 row, written at test time (see
 * `fixtures.mjs` for why no source fixture is committed under `test/`).
 *
 * Each fixture is `{ files, defs, edges, refs, absent }`:
 * - `defs`: `{ path, name, kind, at, end? }` — `at` is a text on the definition's line (the test
 *   turns it into a 1-based line), `end` a text on its last line. Every one is found by the regex
 *   tier (tier 0), the only tier built (no grammar is vendored): `rx: true` throughout.
 * - `edges`: `{ from, to, how? }` file edges the snapshot must hold.
 * - `refs`: `{ path, name }` names the file's `r` map must hold.
 * - `absent`: `{ path, name }` names that must NOT be definitions there (locals, keywords).
 */

const json = (v) => JSON.stringify(v, null, 2);

export const REPOS = {
  frappe: {
    files: {
      "myapp/__init__.py": "__version__ = \"1.0.0\"\n",
      "myapp/hooks.py": [
        "app_name = \"myapp\"",
        "doc_events = {",
        "    \"Sales Invoice\": {\"on_submit\": \"myapp.events.on_submit\"}",
        "}",
        "scheduler_events = {\"daily\": [\"myapp.tasks.daily_cleanup\"]}",
        "",
      ].join("\n"),
      "myapp/events.py": [
        "import frappe",
        "",
        "",
        "def on_submit(doc, method=None):",
        "    \"\"\"Mark the invoice as sent.\"\"\"",
        "    frappe.get_doc(\"Sales Invoice\", doc.name)",
        "",
      ].join("\n"),
      "myapp/tasks.py": "def daily_cleanup():\n    pass\n",
      "myapp/api.py": [
        "import frappe",
        "",
        "",
        "@frappe.whitelist(allow_guest=True)",
        "def get_items(item_code):",
        "    return frappe.get_all(\"Item\", filters={\"item_code\": item_code})",
        "",
      ].join("\n"),
      "myapp/patches.txt": "myapp.patches.v1.fix_names\n",
      "myapp/patches/__init__.py": "",
      "myapp/patches/v1/__init__.py": "",
      "myapp/patches/v1/fix_names.py": "def execute():\n    pass\n",
      "myapp/selling/__init__.py": "",
      "myapp/selling/doctype/__init__.py": "",
      "myapp/selling/doctype/sales_invoice/__init__.py": "",
      "myapp/selling/doctype/sales_invoice/sales_invoice.json": json({
        doctype: "DocType", name: "Sales Invoice", module: "Selling", is_submittable: 1,
        description: "an ignored value", fields: [
          { fieldname: "customer", fieldtype: "Link", options: "Customer" },
          { fieldname: "items", fieldtype: "Table", options: "Sales Invoice Item" },
          { fieldname: "status", fieldtype: "Select", options: "Draft\nPaid" },
        ],
      }) + "\n",
      "myapp/selling/doctype/sales_invoice/sales_invoice.py": [
        "import frappe",
        "from frappe.model.document import Document",
        "",
        "",
        "class SalesInvoice(Document):",
        "    def validate(self):",
        "        self.total = 0",
        "",
        "    @frappe.whitelist()",
        "    def make_payment(self):",
        "        return 1",
        "",
      ].join("\n"),
      "myapp/selling/doctype/sales_invoice/sales_invoice.js": [
        "frappe.ui.form.on(\"Sales Invoice\", {",
        "    refresh(frm) {",
        "        frm.call(\"make_payment\");",
        "    },",
        "    customer: function (frm) {",
        "        frappe.call(\"myapp.api.get_items\");",
        "    },",
        "});",
        "",
      ].join("\n"),
    },
    defs: [
      { path: "myapp/hooks.py", name: "doc_events", kind: "config", at: "doc_events =" },
      { path: "myapp/hooks.py", name: "scheduler_events", kind: "config", at: "scheduler_events =" },
      { path: "myapp/events.py", name: "on_submit", kind: "function", at: "def on_submit", end: "frappe.get_doc" },
      { path: "myapp/api.py", name: "get_items", kind: "function", at: "def get_items" },
      { path: "myapp/api.py", name: "myapp.api.get_items", kind: "api", at: "def get_items" },
      { path: "myapp/selling/doctype/sales_invoice/sales_invoice.json", name: "Sales Invoice", kind: "doctype", at: "\"name\": \"Sales Invoice\"" },
      { path: "myapp/selling/doctype/sales_invoice/sales_invoice.json", name: "Sales Invoice.customer", kind: "field", at: "\"fieldname\": \"customer\"" },
      { path: "myapp/selling/doctype/sales_invoice/sales_invoice.py", name: "SalesInvoice", kind: "class", at: "class SalesInvoice", end: "return 1" },
      { path: "myapp/selling/doctype/sales_invoice/sales_invoice.py", name: "validate", kind: "method", at: "def validate" },
      { path: "myapp/selling/doctype/sales_invoice/sales_invoice.py", name: "make_payment", kind: "method", at: "def make_payment" },
      { path: "myapp/selling/doctype/sales_invoice/sales_invoice.js", name: "Sales Invoice.refresh", kind: "event", at: "refresh(frm)" },
      { path: "myapp/selling/doctype/sales_invoice/sales_invoice.js", name: "Sales Invoice.customer", kind: "event", at: "customer: function" },
      { path: "myapp/patches/v1/fix_names.py", name: "execute", kind: "function", at: "def execute" },
    ],
    edges: [
      { from: "myapp/hooks.py", to: "myapp/events.py", how: "string" },
      { from: "myapp/hooks.py", to: "myapp/tasks.py", how: "string" },
      { from: "myapp/patches.txt", to: "myapp/patches/v1/fix_names.py", how: "string" },
      { from: "myapp/selling/doctype/sales_invoice/sales_invoice.js", to: "myapp/api.py", how: "string" },
      { from: "myapp/selling/doctype/sales_invoice/sales_invoice.js", to: "myapp/selling/doctype/sales_invoice/sales_invoice.py", how: "string" },
      { from: "myapp/events.py", to: "myapp/selling/doctype/sales_invoice/sales_invoice.json", how: "string" },
    ],
    absent: [{ path: "myapp/hooks.py", name: "app_name", kind: "variable" }],
  },

  nextjs: {
    files: {
      "package.json": json({ name: "web", dependencies: { next: "16.0.0", react: "19.0.0" } }),
      "tsconfig.json": "{\n  // comments are allowed here\n  \"compilerOptions\": { \"baseUrl\": \".\", \"paths\": { \"@/*\": [\"./src/*\"] } },\n}\n",
      "src/app/api/projects/[id]/route.ts": [
        "import { NextResponse } from \"next/server\";",
        "import { loadProject } from \"@/lib/projects\";",
        "",
        "export async function GET(req: Request) {",
        "  return NextResponse.json(await loadProject(\"x\"));",
        "}",
        "",
      ].join("\n"),
      "src/app/(marketing)/about/page.tsx": [
        "import { Card } from \"@/components\";",
        "",
        "export default function AboutPage() {",
        "  return <Card title=\"About\" />;",
        "}",
        "",
      ].join("\n"),
      "src/app/layout.tsx": [
        "export default function RootLayout({ children }: { children: React.ReactNode }) {",
        "  return <html><body>{children}</body></html>;",
        "}",
        "",
      ].join("\n"),
      "src/middleware.ts": "export function middleware() {\n  return null;\n}\n",
      "src/lib/projects.ts": "/** Load one project. */\nexport async function loadProject(id: string) {\n  const data = { id };\n  return data;\n}\n",
      "src/components/index.ts": "export * from \"./Card\";\n",
      "src/components/Card.tsx": "export function Card({ title }: { title: string }) {\n  return <div className=\"card\">{title}</div>;\n}\n",
      "src/lib/actions.ts": "\"use server\";\n\nexport async function saveProject(id: string) {\n  return id;\n}\n",
      "src/lib/all.ts": [
        "import * as projects from \"./projects\";",
        "import { loadProject as load } from \"./projects\";",
        "",
        "export function both() {",
        "  return [projects.loadProject(\"a\"), load(\"b\")];",
        "}",
        "",
      ].join("\n"),
    },
    defs: [
      { path: "src/app/api/projects/[id]/route.ts", name: "GET /api/projects/[id]", kind: "route", at: "export async function GET" },
      { path: "src/app/api/projects/[id]/route.ts", name: "GET", kind: "function", at: "export async function GET", end: "^}" },
      { path: "src/app/(marketing)/about/page.tsx", name: "/about", kind: "page", at: "export default" },
      { path: "src/app/(marketing)/about/page.tsx", name: "AboutPage", kind: "component", at: "export default" },
      { path: "src/app/layout.tsx", name: "layout /", kind: "page", at: "export default" },
      { path: "src/middleware.ts", name: "ANY middleware", kind: "route", at: "export function middleware" },
      { path: "src/lib/projects.ts", name: "loadProject", kind: "function", at: "export async function loadProject", end: "^}" },
      { path: "src/components/Card.tsx", name: "Card", kind: "component", at: "export function Card" },
      { path: "src/lib/actions.ts", name: "saveProject", kind: "api", at: "export async function saveProject" },
    ],
    edges: [
      { from: "src/app/api/projects/[id]/route.ts", to: "src/lib/projects.ts", how: "import" },
      { from: "src/app/(marketing)/about/page.tsx", to: "src/components/Card.tsx", how: "import" },
      { from: "src/lib/all.ts", to: "src/lib/projects.ts", how: "import" },
    ],
    refs: [{ path: "src/lib/all.ts", name: "loadProject" }],
    absent: [{ path: "src/lib/projects.ts", name: "data" }, { path: "src/lib/all.ts", name: "load", ref: true }],
  },

  reactNative: {
    files: {
      "package.json": json({ dependencies: { "react-native": "0.80.0", react: "19.0.0" } }),
      "App.tsx": "import { Button } from \"./Button\";\nexport default function App() {\n  return <Button />;\n}\n",
      "Button.ios.tsx": "export function Button() {\n  return <View />;\n}\n",
      "Button.android.tsx": "export function Button() {\n  return <View />;\n}\n",
      "useCounter.ts": "export function useCounter() {\n  return 0;\n}\n",
    },
    defs: [
      { path: "Button.ios.tsx", name: "Button", kind: "component", at: "export function Button" },
      { path: "useCounter.ts", name: "useCounter", kind: "hook", at: "export function useCounter" },
      { path: "App.tsx", name: "App", kind: "component", at: "export default function App" },
    ],
    edges: [{ from: "App.tsx", to: "Button.ios.tsx", how: "import" }, { from: "App.tsx", to: "Button.android.tsx", how: "import" }],
  },

  rust: {
    files: {
      "Cargo.toml": "[package]\nname = \"app\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
      "src/main.rs": [
        "mod db;",
        "use crate::db::Pool;",
        "",
        "/// Say hello.",
        "#[tauri::command]",
        "fn greet(name: &str) -> String {",
        "    let pool = Pool::new();",
        "    format!(\"hi {}\", name)",
        "}",
        "",
        "#[get(\"/health\")]",
        "async fn health() -> &'static str { \"ok\" }",
        "",
        "macro_rules! square {",
        "    ($x:expr) => { $x * $x };",
        "}",
        "",
      ].join("\n"),
      "src/db.rs": [
        "pub struct Pool {",
        "    pub size: usize,",
        "}",
        "",
        "impl Pool {",
        "    pub fn new() -> Self {",
        "        Pool { size: 1 }",
        "    }",
        "}",
        "",
        "pub trait Store {",
        "    fn get(&self, key: &str) -> Option<String>;",
        "}",
        "",
      ].join("\n"),
    },
    defs: [
      { path: "src/main.rs", name: "greet", kind: "api", at: "fn greet", end: "^}" },
      { path: "src/main.rs", name: "GET /health", kind: "route", at: "#[get" },
      { path: "src/main.rs", name: "square", kind: "macro", at: "macro_rules!" },
      { path: "src/main.rs", name: "db", kind: "module", at: "mod db;" },
      { path: "src/db.rs", name: "Pool", kind: "struct", at: "pub struct Pool", end: "^}" },
      { path: "src/db.rs", name: "size", kind: "field", at: "pub size" },
      { path: "src/db.rs", name: "new", kind: "method", at: "pub fn new", parent: "Pool" },
      { path: "src/db.rs", name: "Store", kind: "trait", at: "pub trait Store" },
      { path: "src/db.rs", name: "get", kind: "method", at: "fn get", parent: "Store" },
    ],
    edges: [{ from: "src/main.rs", to: "src/db.rs", how: "import" }],
    absent: [{ path: "src/main.rs", name: "pool" }],
  },

  python: {
    files: {
      "app/__init__.py": "",
      "app/views.py": [
        "from flask import Flask",
        "from .models import User",
        "",
        "__all__ = [\"index\"]",
        "app = Flask(__name__)",
        "",
        "",
        "@app.route(\"/users\", methods=[\"GET\", \"POST\"])",
        "def index():",
        "    \"\"\"List users.\"\"\"",
        "    users = User.query()",
        "    return users",
        "",
        "",
        "def _helper():",
        "    return 1",
        "",
      ].join("\n"),
      "app/models.py": "class User:\n    table = \"users\"\n\n    def query(self):\n        return []\n",
      "app/urls.py": "from django.urls import path\nfrom . import views\n\nurlpatterns = [path(\"users/\", views.index)]\n",
      "app/api.py": "from fastapi import APIRouter\n\nrouter = APIRouter()\n\n\n@router.get(\"/items/{item_id}\")\nasync def read_item(item_id: int):\n    return item_id\n",
    },
    defs: [
      { path: "app/views.py", name: "GET /users", kind: "route", at: "@app.route" },
      { path: "app/views.py", name: "POST /users", kind: "route", at: "@app.route" },
      { path: "app/views.py", name: "index", kind: "function", at: "def index", end: "return users", exported: true },
      { path: "app/views.py", name: "_helper", kind: "function", at: "def _helper", exported: false },
      { path: "app/models.py", name: "User", kind: "class", at: "class User", end: "return []" },
      { path: "app/models.py", name: "query", kind: "method", at: "def query", parent: "User" },
      { path: "app/models.py", name: "table", kind: "field", at: "table =" },
      { path: "app/urls.py", name: "ANY /users", kind: "route", at: "path(" },
      { path: "app/api.py", name: "GET /items/{item_id}", kind: "route", at: "@router.get" },
    ],
    edges: [{ from: "app/views.py", to: "app/models.py", how: "import" }, { from: "app/urls.py", to: "app/views.py", how: "import" }],
    absent: [{ path: "app/views.py", name: "users" }],
  },

  css: {
    files: {
      "styles/globals.css": [
        ":root {",
        "  --color-brand: #0a7;",
        "}",
        "/* .commented { } */",
        ".btn, .btn-primary:hover {",
        "  color: var(--color-brand);",
        "}",
        "#main { display: block; }",
        "@keyframes spin { from { opacity: 0; } to { opacity: 1; } }",
        "@layer base, components;",
        "@media (min-width: 40em) { .wide { width: 100%; } }",
        "",
      ].join("\n"),
    },
    styles: [
      { path: "styles/globals.css", name: "--color-brand", kind: "css_var", at: "--color-brand:" },
      { path: "styles/globals.css", name: ".btn", kind: "selector", at: ".btn," },
      { path: "styles/globals.css", name: ".btn-primary", kind: "selector", at: ".btn," },
      { path: "styles/globals.css", name: "#main", kind: "selector", at: "#main" },
      { path: "styles/globals.css", name: "spin", kind: "keyframes", at: "@keyframes" },
      { path: "styles/globals.css", name: "base", kind: "layer", at: "@layer" },
      { path: "styles/globals.css", name: ".wide", kind: "selector", at: "@media" },
    ],
    noStyles: [{ path: "styles/globals.css", name: ".commented" }, { path: "styles/globals.css", name: "#0a7" }],
  },

  tailwind: {
    files: {
      "tailwind.config.js": "module.exports = {\n  theme: {\n    extend: {\n      colors: {\n        brand: \"#0a7\",\n      },\n      spacing: { gutter: \"2rem\" },\n    },\n  },\n};\n",
      "app.css": "@import \"tailwindcss\";\n@theme {\n  --color-ink: #111;\n}\n@utility tab-4 {\n  tab-size: 4;\n}\n.btn { @apply rounded px-4; }\n",
    },
    styles: [
      { path: "tailwind.config.js", name: "colors.brand", kind: "token", at: "brand:" },
      { path: "tailwind.config.js", name: "spacing.gutter", kind: "token", at: "spacing:" },
      { path: "app.css", name: "--color-ink", kind: "token", at: "--color-ink" },
      { path: "app.css", name: "tab-4", kind: "utility", at: "@utility" },
    ],
    refs: [{ path: "app.css", name: "rounded" }],
  },

  html: {
    files: {
      "templates/index.html": "<!-- <div id=\"old\"></div> -->\n<div id=\"app\" onclick=\"openMenu()\"></div>\n<script>\n  customElements.define(\"user-card\", class extends HTMLElement {});\n</script>\n",
      "templates/page.jinja": "<section id=\"hero\">{{ title }}</section>\n",
    },
    styles: [
      { path: "templates/index.html", name: "#app", kind: "html_id", at: "id=\"app\"" },
      { path: "templates/index.html", name: "user-card", kind: "custom_element", at: "customElements.define" },
      { path: "templates/page.jinja", name: "#hero", kind: "html_id", at: "hero" },
    ],
    noStyles: [{ path: "templates/index.html", name: "#old" }],
    refs: [{ path: "templates/index.html", name: "openMenu" }],
  },

  java: {
    files: {
      "src/main/java/com/acme/web/UserController.java": [
        "package com.acme.web;",
        "",
        "import com.acme.data.UserRepo;",
        "",
        "@RestController",
        "@RequestMapping(\"/api\")",
        "public class UserController {",
        "    private final UserRepo repo;",
        "",
        "    public UserController(UserRepo repo) {",
        "        this.repo = repo;",
        "    }",
        "",
        "    @GetMapping(\"/users\")",
        "    public List<User> list() {",
        "        return repo.findAll();",
        "    }",
        "}",
        "",
      ].join("\n"),
      "src/main/java/com/acme/data/UserRepo.java": "package com.acme.data;\n\npublic interface UserRepo {\n    List<User> findAll();\n}\n",
      "app/src/main/java/com/acme/MainActivity.java": "package com.acme;\n\npublic class MainActivity extends AppCompatActivity {\n    @Override\n    protected void onCreate(Bundle b) {\n        super.onCreate(b);\n    }\n}\n",
    },
    defs: [
      { path: "src/main/java/com/acme/web/UserController.java", name: "UserController", kind: "class", at: "public class UserController", end: "^}" },
      { path: "src/main/java/com/acme/web/UserController.java", name: "UserController", kind: "constructor", at: "public UserController(" },
      { path: "src/main/java/com/acme/web/UserController.java", name: "list", kind: "method", at: "public List<User> list", parent: "UserController" },
      { path: "src/main/java/com/acme/web/UserController.java", name: "repo", kind: "field", at: "private final UserRepo repo" },
      { path: "src/main/java/com/acme/web/UserController.java", name: "GET /api/users", kind: "route", at: "@GetMapping" },
      { path: "src/main/java/com/acme/data/UserRepo.java", name: "UserRepo", kind: "interface", at: "public interface UserRepo" },
      { path: "app/src/main/java/com/acme/MainActivity.java", name: "MainActivity", kind: "component", at: "public class MainActivity" },
      { path: "app/src/main/java/com/acme/MainActivity.java", name: "onCreate", kind: "method", at: "void onCreate" },
    ],
    edges: [{ from: "src/main/java/com/acme/web/UserController.java", to: "src/main/java/com/acme/data/UserRepo.java", how: "import" }],
  },

  vanillaJs: {
    files: {
      "lib/util.js": "function add(a, b) {\n  return a + b;\n}\nexports.twice = function (x) {\n  return add(x, x);\n};\nmodule.exports.add = add;\n",
      "public/app.js": "window.boot = function () {\n  document.getElementById(\"app\");\n};\nconst util = require(\"../lib/util\");\nutil.twice(2);\n",
    },
    defs: [
      { path: "lib/util.js", name: "add", kind: "function", at: "function add" },
      { path: "lib/util.js", name: "twice", kind: "function", at: "exports.twice" },
      { path: "public/app.js", name: "boot", kind: "function", at: "window.boot" },
    ],
    edges: [{ from: "public/app.js", to: "lib/util.js", how: "import" }],
  },

  vue: {
    files: {
      "package.json": json({ dependencies: { vue: "3.5.0" } }),
      "src/components/UserCard.vue": "<template>\n  <div class=\"card\"><user-avatar :user=\"user\" /></div>\n</template>\n<script setup lang=\"ts\">\nimport UserAvatar from \"./UserAvatar.vue\";\nfunction greet(name: string) {\n  return name;\n}\n</script>\n<style scoped>\n.card { padding: 1rem; }\n</style>\n",
      "src/components/UserAvatar.vue": "<template><img /></template>\n<script>\nexport default { name: \"UserAvatar\" };\n</script>\n",
      "src/stores/user.ts": "export const useUserStore = defineStore(\"user\", () => {\n  return {};\n});\n",
    },
    defs: [
      { path: "src/components/UserCard.vue", name: "UserCard", kind: "component", at: "<template>" },
      { path: "src/components/UserCard.vue", name: "greet", kind: "function", at: "function greet" },
      { path: "src/components/UserAvatar.vue", name: "UserAvatar", kind: "component", at: "<template>" },
      { path: "src/stores/user.ts", name: "useUserStore", kind: "hook", at: "export const useUserStore" },
    ],
    styles: [{ path: "src/components/UserCard.vue", name: ".card", kind: "selector", at: ".card {" }],
    refs: [{ path: "src/components/UserCard.vue", name: "UserAvatar" }],
    edges: [{ from: "src/components/UserCard.vue", to: "src/components/UserAvatar.vue", how: "import" }],
  },

  svelte: {
    files: {
      "package.json": json({ devDependencies: { "@sveltejs/kit": "2.0.0", svelte: "5.0.0" } }),
      "src/routes/(app)/blog/+page.svelte": "<script>\n  import Counter from \"$lib/Counter.svelte\";\n</script>\n<Counter />\n",
      "src/routes/(app)/+layout.svelte": "<slot />\n",
      "src/routes/api/posts/+server.ts": "export async function GET() {\n  return new Response(\"[]\");\n}\nexport const POST = async () => new Response(\"ok\");\n",
      "src/lib/Counter.svelte": "<script lang=\"ts\">\n  let count = 0;\n  export function reset() {\n    count = 0;\n  }\n</script>\n<button on:click={reset}>{count}</button>\n",
    },
    defs: [
      { path: "src/routes/(app)/blog/+page.svelte", name: "/blog", kind: "page", at: "<script>" },
      { path: "src/routes/(app)/+layout.svelte", name: "layout /", kind: "page", at: "<slot" },
      { path: "src/routes/api/posts/+server.ts", name: "GET /api/posts", kind: "route", at: "export async function GET" },
      { path: "src/routes/api/posts/+server.ts", name: "POST /api/posts", kind: "route", at: "export const POST" },
      { path: "src/lib/Counter.svelte", name: "Counter", kind: "component", at: "<script" },
      { path: "src/lib/Counter.svelte", name: "reset", kind: "function", at: "export function reset" },
    ],
    refs: [{ path: "src/routes/(app)/blog/+page.svelte", name: "Counter" }],
  },

  angular: {
    files: {
      "package.json": json({ dependencies: { "@angular/core": "20.0.0" } }),
      "src/app/user.component.ts": "import { Component } from \"@angular/core\";\n\n@Component({\n  selector: \"app-user\",\n  templateUrl: \"./user.component.html\",\n})\nexport class UserComponent {\n  name = \"\";\n}\n",
      "src/app/user.component.html": "<p>{{ name }}</p>\n",
      "src/app/app.component.html": "<app-user></app-user>\n",
      "src/app/app.routes.ts": "import { UserComponent } from \"./user.component\";\n\nexport const routes = [\n  { path: \"users\", component: UserComponent },\n];\n",
      "src/app/data.service.ts": "@Injectable({ providedIn: \"root\" })\nexport class DataService {\n  load() {\n    return 1;\n  }\n}\n",
    },
    defs: [
      { path: "src/app/user.component.ts", name: "UserComponent", kind: "component", at: "export class UserComponent" },
      { path: "src/app/user.component.ts", name: "app-user", kind: "component", at: "selector:" },
      { path: "src/app/user.component.ts", name: "name", kind: "field", at: "name = " },
      { path: "src/app/app.routes.ts", name: "ANY /users", kind: "route", at: "path: \"users\"" },
      { path: "src/app/data.service.ts", name: "DataService", kind: "class", at: "export class DataService" },
      { path: "src/app/data.service.ts", name: "load", kind: "method", at: "load()" },
    ],
    edges: [{ from: "src/app/app.routes.ts", to: "src/app/user.component.ts", how: "import" }],
  },

  nodeBackends: {
    files: {
      "package.json": json({ dependencies: { express: "5.0.0", "@nestjs/core": "11.0.0" } }),
      "src/server.js": "const express = require(\"express\");\nconst { listUsers } = require(\"./users\");\nconst app = express();\nconst router = express.Router();\napp.get(\"/users\", listUsers);\nrouter.post(\"/users/:id\", auth, listUsers);\napp.use(\"/api\", router);\nfastify.route({ method: \"PUT\", url: \"/items\" });\n",
      "src/users.js": "function listUsers(req, res) {\n  res.json([]);\n}\nmodule.exports = { listUsers };\n",
      "src/cats.controller.ts": "@Controller(\"cats\")\nexport class CatsController {\n  @Get(\":id\")\n  findOne() {\n    return 1;\n  }\n  @Post()\n  create() {}\n}\n",
    },
    defs: [
      { path: "src/server.js", name: "GET /users", kind: "route", at: "app.get" },
      { path: "src/server.js", name: "POST /users/:id", kind: "route", at: "router.post" },
      { path: "src/server.js", name: "ANY /api", kind: "route", at: "app.use" },
      { path: "src/server.js", name: "PUT /items", kind: "route", at: "fastify.route" },
      { path: "src/cats.controller.ts", name: "GET /cats/:id", kind: "route", at: "@Get" },
      { path: "src/cats.controller.ts", name: "POST /cats", kind: "route", at: "@Post" },
      { path: "src/users.js", name: "listUsers", kind: "function", at: "function listUsers" },
    ],
    edges: [{ from: "src/server.js", to: "src/users.js", how: "import" }],
  },

  astro: {
    files: {
      "package.json": json({ dependencies: { astro: "5.0.0" } }),
      "src/pages/blog/index.astro": "---\nimport Layout from \"../../layouts/Layout.astro\";\nfunction title() {\n  return \"Blog\";\n}\n---\n<Layout><h1>{title()}</h1></Layout>\n",
      "src/layouts/Layout.astro": "---\n---\n<html><slot /></html>\n",
      "src/pages/api/posts.ts": "export async function GET() {\n  return new Response(\"[]\");\n}\n",
    },
    defs: [
      { path: "src/pages/blog/index.astro", name: "/blog", kind: "page", at: "---" },
      { path: "src/pages/blog/index.astro", name: "Index", kind: "component", at: "---" },
      { path: "src/pages/blog/index.astro", name: "title", kind: "function", at: "function title" },
      { path: "src/pages/api/posts.ts", name: "GET /api/posts", kind: "route", at: "export async function GET" },
    ],
    refs: [{ path: "src/pages/blog/index.astro", name: "Layout" }],
    edges: [{ from: "src/pages/blog/index.astro", to: "src/layouts/Layout.astro", how: "import" }],
  },

  flutter: {
    files: {
      "pubspec.yaml": "name: shop\nversion: 1.0.0\n",
      "lib/main.dart": "import 'package:flutter/material.dart';\nimport 'package:shop/cart.dart';\n\nclass ShopApp extends StatelessWidget {\n  @override\n  Widget build(BuildContext context) {\n    return Cart();\n  }\n}\n\nfinal router = GoRouter(routes: [GoRoute(path: '/cart', builder: (c, s) => Cart())]);\n",
      "lib/cart.dart": "class Cart extends StatefulWidget {\n  const Cart({super.key});\n}\n\nint total(List<int> items) {\n  return items.length;\n}\n",
    },
    defs: [
      { path: "lib/main.dart", name: "ShopApp", kind: "component", at: "class ShopApp" },
      { path: "lib/main.dart", name: "build", kind: "method", at: "Widget build" },
      { path: "lib/main.dart", name: "ANY /cart", kind: "route", at: "GoRoute(" },
      { path: "lib/cart.dart", name: "Cart", kind: "component", at: "class Cart" },
      { path: "lib/cart.dart", name: "total", kind: "function", at: "int total" },
    ],
    edges: [{ from: "lib/main.dart", to: "lib/cart.dart", how: "import" }],
  },

  swift: {
    files: {
      "Sources/App/ContentView.swift": "import SwiftUI\n\nstruct ContentView: View {\n    var title: String\n    var body: some View {\n        Text(title)\n    }\n    func reload() {\n    }\n}\n",
      "Sources/App/Model.swift": "final class Model {\n    init() {}\n    func load() -> Int { 1 }\n}\n\nextension Model {\n    func save() {}\n}\n",
    },
    defs: [
      { path: "Sources/App/ContentView.swift", name: "ContentView", kind: "component", at: "struct ContentView" },
      { path: "Sources/App/ContentView.swift", name: "title", kind: "property", at: "var title" },
      { path: "Sources/App/ContentView.swift", name: "reload", kind: "method", at: "func reload", parent: "ContentView" },
      { path: "Sources/App/Model.swift", name: "Model", kind: "class", at: "final class Model" },
      { path: "Sources/App/Model.swift", name: "init", kind: "constructor", at: "init()" },
      { path: "Sources/App/Model.swift", name: "save", kind: "method", at: "func save", parent: "Model" },
    ],
  },

  electron: {
    files: {
      "package.json": json({ devDependencies: { electron: "39.0.0" } }),
      "main.js": "const { ipcMain } = require(\"electron\");\nipcMain.handle(\"app:get-version\", () => \"1.0\");\n",
      "preload.js": "contextBridge.exposeInMainWorld(\"api\", { version: () => ipcRenderer.invoke(\"app:get-version\") });\n",
    },
    defs: [
      { path: "main.js", name: "app:get-version", kind: "ipc", at: "ipcMain.handle" },
      { path: "preload.js", name: "window.api", kind: "variable", at: "exposeInMainWorld" },
    ],
    edges: [{ from: "preload.js", to: "main.js", how: "string" }],
  },

  cpp: {
    files: {
      "include/engine.h": "#pragma once\n#define ENGINE_VERSION 2\n\nclass Engine {\npublic:\n    Engine();\n    int run(int steps);\nprivate:\n    int count_ = 0;\n};\n",
      "src/engine.cpp": "#include \"engine.h\"\n#include <vector>\n\nEngine::Engine() {}\n\nint Engine::run(int steps) {\n    return steps + count_;\n}\n\nstatic int helper(int x) {\n    return x;\n}\n",
      "src/util.c": "#include <stdio.h>\n\ntypedef struct Point {\n    int x;\n} Point;\n\nint area(int w, int h) {\n    return w * h;\n}\n",
    },
    defs: [
      { path: "include/engine.h", name: "Engine", kind: "class", at: "class Engine", end: "^};" },
      { path: "include/engine.h", name: "run", kind: "method", at: "int run", parent: "Engine" },
      { path: "include/engine.h", name: "ENGINE_VERSION", kind: "macro", at: "#define" },
      { path: "include/engine.h", name: "count_", kind: "field", at: "count_" },
      { path: "src/engine.cpp", name: "run", kind: "method", at: "int Engine::run" },
      { path: "src/engine.cpp", name: "helper", kind: "function", at: "static int helper", exported: false },
      { path: "src/util.c", name: "area", kind: "function", at: "int area" },
      { path: "src/util.c", name: "Point", kind: "struct", at: "typedef struct Point" },
    ],
    edges: [{ from: "src/engine.cpp", to: "include/engine.h", how: "import" }],
  },

  csharp: {
    files: {
      "Controllers/UsersController.cs": "using App.Data;\n\nnamespace App.Controllers\n{\n    [ApiController]\n    [Route(\"api/[controller]\")]\n    public class UsersController : ControllerBase\n    {\n        public string Name { get; set; }\n\n        [HttpGet(\"{id}\")]\n        public IActionResult Get(int id)\n        {\n            return Ok(id);\n        }\n    }\n}\n",
      "Program.cs": "var app = WebApplication.Create(args);\napp.MapGet(\"/health\", () => \"ok\");\n",
    },
    defs: [
      { path: "Controllers/UsersController.cs", name: "App.Controllers", kind: "namespace", at: "namespace App.Controllers" },
      { path: "Controllers/UsersController.cs", name: "UsersController", kind: "class", at: "public class UsersController" },
      { path: "Controllers/UsersController.cs", name: "Name", kind: "property", at: "public string Name" },
      { path: "Controllers/UsersController.cs", name: "Get", kind: "method", at: "public IActionResult Get", parent: "UsersController" },
      { path: "Controllers/UsersController.cs", name: "GET /api/users/{id}", kind: "route", at: "[HttpGet" },
      { path: "Program.cs", name: "GET /health", kind: "route", at: "MapGet" },
    ],
  },

  go: {
    files: {
      "go.mod": "module example.com/app\n\ngo 1.22\n",
      "internal/store/store.go": "package store\n\n// Store keeps users.\ntype Store struct {\n\tUsers []string\n}\n\nconst MaxUsers = 10\n\nfunc (s *Store) Add(name string) {\n\ts.Users = append(s.Users, name)\n}\n\nfunc New() *Store {\n\treturn &Store{}\n}\n",
      "main.go": "package main\n\nimport (\n\t\"net/http\"\n\n\t\"example.com/app/internal/store\"\n)\n\nfunc handler(w http.ResponseWriter, r *http.Request) {\n\ts := store.New()\n\ts.Add(\"x\")\n}\n\nfunc main() {\n\thttp.HandleFunc(\"/users\", handler)\n\tr.GET(\"/ping\", handler)\n}\n",
    },
    defs: [
      { path: "internal/store/store.go", name: "Store", kind: "struct", at: "type Store struct", end: "^}" },
      { path: "internal/store/store.go", name: "Users", kind: "field", at: "Users []string" },
      { path: "internal/store/store.go", name: "MaxUsers", kind: "constant", at: "const MaxUsers" },
      { path: "internal/store/store.go", name: "Add", kind: "method", at: "func (s *Store) Add", parent: "Store", end: "^}" },
      { path: "internal/store/store.go", name: "New", kind: "function", at: "func New" },
      { path: "main.go", name: "ANY /users", kind: "route", at: "HandleFunc" },
      { path: "main.go", name: "GET /ping", kind: "route", at: "r.GET" },
      { path: "main.go", name: "handler", kind: "function", at: "func handler", exported: false },
    ],
    edges: [{ from: "main.go", to: "internal/store/store.go", how: "import" }],
    absent: [{ path: "main.go", name: "s", ref: true }],
  },

  php: {
    files: {
      "composer.json": json({ autoload: { "psr-4": { "App\\": "app/" } } }),
      "routes/web.php": "<?php\nuse App\\Http\\Controllers\\UserController;\n\nRoute::get('/users', [UserController::class, 'index']);\nadd_action('init', 'boot_plugin');\n",
      "app/Http/Controllers/UserController.php": "<?php\nnamespace App\\Http\\Controllers;\n\nclass UserController extends Controller\n{\n    public $title;\n    const LIMIT = 10;\n\n    public function index()\n    {\n        return view('users');\n    }\n}\n",
      "plugin.php": "<?php\nfunction boot_plugin() {\n    return 1;\n}\n",
    },
    defs: [
      { path: "routes/web.php", name: "GET /users", kind: "route", at: "Route::get" },
      { path: "app/Http/Controllers/UserController.php", name: "UserController", kind: "class", at: "class UserController" },
      { path: "app/Http/Controllers/UserController.php", name: "index", kind: "method", at: "public function index", parent: "UserController" },
      { path: "app/Http/Controllers/UserController.php", name: "title", kind: "property", at: "public $title" },
      { path: "app/Http/Controllers/UserController.php", name: "LIMIT", kind: "constant", at: "const LIMIT" },
      { path: "plugin.php", name: "boot_plugin", kind: "function", at: "function boot_plugin" },
    ],
    edges: [{ from: "routes/web.php", to: "app/Http/Controllers/UserController.php", how: "import" }, { from: "routes/web.php", to: "plugin.php" }],
  },

  ruby: {
    files: {
      "config/routes.rb": "Rails.application.routes.draw do\n  get 'users', to: 'users#index'\n  resources :photos\nend\n",
      "app/controllers/users_controller.rb": "class UsersController < ApplicationController\n  attr_reader :page\n  PER_PAGE = 20\n\n  def index\n    @users = []\n  end\n\n  def self.helper?\n    true\n  end\nend\n",
      "lib/tools.rb": "require_relative 'helpers'\nmodule Tools\n  def self.run\n    helper_one\n  end\nend\n",
      "lib/helpers.rb": "def helper_one\nend\n",
    },
    defs: [
      { path: "config/routes.rb", name: "GET /users", kind: "route", at: "get 'users'" },
      { path: "config/routes.rb", name: "ANY /photos", kind: "route", at: "resources" },
      { path: "app/controllers/users_controller.rb", name: "UsersController", kind: "class", at: "class UsersController", end: "^end" },
      { path: "app/controllers/users_controller.rb", name: "index", kind: "method", at: "def index", parent: "UsersController", end: "  end" },
      { path: "app/controllers/users_controller.rb", name: "helper?", kind: "method", at: "def self.helper?" },
      { path: "app/controllers/users_controller.rb", name: "PER_PAGE", kind: "constant", at: "PER_PAGE" },
      { path: "lib/tools.rb", name: "Tools", kind: "module", at: "module Tools" },
      { path: "lib/helpers.rb", name: "helper_one", kind: "function", at: "def helper_one" },
    ],
    edges: [{ from: "config/routes.rb", to: "app/controllers/users_controller.rb" }, { from: "lib/tools.rb", to: "lib/helpers.rb", how: "import" }],
  },

  kotlin: {
    files: {
      "app/src/main/kotlin/com/acme/Greeting.kt": "package com.acme\n\nimport androidx.compose.runtime.Composable\n\n@Composable\nfun Greeting(name: String) {\n    Text(name)\n}\n\ndata class User(val id: Int) {\n    fun label(): String = \"u\" + id\n}\n\nval DEFAULT_NAME = \"x\"\n",
      "server/src/main/kotlin/com/acme/Routes.kt": "package com.acme\n\nfun Application.module() {\n    routing {\n        get(\"/health\") {\n            call.respondText(\"ok\")\n        }\n    }\n}\n",
    },
    defs: [
      { path: "app/src/main/kotlin/com/acme/Greeting.kt", name: "Greeting", kind: "component", at: "fun Greeting" },
      { path: "app/src/main/kotlin/com/acme/Greeting.kt", name: "User", kind: "class", at: "data class User" },
      { path: "app/src/main/kotlin/com/acme/Greeting.kt", name: "label", kind: "method", at: "fun label", parent: "User" },
      { path: "app/src/main/kotlin/com/acme/Greeting.kt", name: "DEFAULT_NAME", kind: "constant", at: "val DEFAULT_NAME" },
      { path: "server/src/main/kotlin/com/acme/Routes.kt", name: "GET /health", kind: "route", at: "get(\"/health\")" },
      { path: "server/src/main/kotlin/com/acme/Routes.kt", name: "module", kind: "function", at: "fun Application.module" },
    ],
  },
};

/** The 1-based line of the first line of `text` holding `needle` (`^x` = starting with x). */
export function lineOf(text, needle, from = 1) {
  const lines = text.split("\n");
  for (let i = from - 1; i < lines.length; i++) {
    if (needle.startsWith("^") ? lines[i].startsWith(needle.slice(1)) : lines[i].includes(needle)) return i + 1;
  }
  return -1;
}
