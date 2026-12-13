#!/usr/bin/env node
/**
 * the-phd-engineer — MCP server. A dependency-free stdio JSON-RPC 2.0 server that
 * exposes the-phd-engineer-project-dashboard's REST API as Claude tools, so an
 * agent can read and build mind-maps and boards. Works against a LOCAL or a
 * HOSTED dashboard — it only needs the base URL + an API key.
 *
 * Config resolution (first match wins, per source):
 *   1. The PROJECT's own key file — `tpe-api-key.json` ({ api_key, url }) in
 *      $PHD_PROJECT_DIR or the cwd. Written into the folder when the project is created,
 *      so working INSIDE a project just picks up its key with nothing to paste.
 *   2. env PHD_DASHBOARD_URL + PHD_API_TOKEN
 *   3. ~/.the-phd-engineer/config.json  { "dashboardUrl": "...", "apiToken": "..." }
 *
 * RESTRICTIONS: stdout is the JSON-RPC channel — logs go to stderr only. Writes
 * are OFF unless PHD_MCP_WRITE=1. The API token is read from env/config and sent
 * only to the configured dashboard over its own transport — never logged.
 */
import { createInterface } from "node:readline";
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const log = (...a) => process.stderr.write(a.join(" ") + "\n");

function loadConfig() {
  let url = "", token = "";
  // 1) The project's OWN key file — most specific, so working inside a project just works.
  const keyFile = path.join(process.env.PHD_PROJECT_DIR || process.cwd(), "tpe-api-key.json");
  if (existsSync(keyFile)) {
    try {
      const k = JSON.parse(readFileSync(keyFile, "utf8"));
      token = k.api_key || "";
      url = k.url || "";
    } catch { /* unreadable — fall through */ }
  }
  // 2) env fills anything the key file didn't provide.
  url = url || process.env.PHD_DASHBOARD_URL || "";
  token = token || process.env.PHD_API_TOKEN || "";
  // 3) ~/.the-phd-engineer/config.json is the global fallback.
  const file = path.join(homedir(), ".the-phd-engineer", "config.json");
  if ((!url || !token) && existsSync(file)) {
    try {
      const c = JSON.parse(readFileSync(file, "utf8"));
      url = url || c.dashboardUrl || "";
      token = token || c.apiToken || "";
    } catch { /* ignore — fall through to the clear error below */ }
  }
  if (!url) throw new Error("no dashboard URL — add a tpe-api-key.json in the project folder, set PHD_DASHBOARD_URL, or run the skill's install prompt (writes ~/.the-phd-engineer/config.json).");
  return { url: url.replace(/\/+$/, ""), token };
}
let CFG;
const cfg = () => (CFG ??= loadConfig());

const WRITE_ENABLED = process.env.PHD_MCP_WRITE === "1";
const WRITE_TOOLS = new Set([
  "phd_create_flow", "phd_update_flow", "phd_create_board", "phd_add_card", "phd_move_card", "phd_connect_app", "phd_kill_port",
  "phd_create_project", "phd_index_project", "phd_raise_item", "phd_set_item_status", "phd_set_item_app", "phd_move_item",
  "phd_add_memory", "phd_delete_memory", "phd_revive_memory", "phd_add_roadmap", "phd_log", "phd_add_sop",
  "phd_update_project", "phd_add_folder", "phd_set_icon", "phd_tag_asset", "phd_set_palette",
  "phd_set_cheatsheet", "phd_set_structure", "phd_add_doc",
  "phd_add_resource", "phd_set_resource_doc", "phd_set_work_prompt",
  "phd_drive_folder", "phd_add_drive_doc",
  "phd_git_fetch", "phd_git_pull", "phd_git_push",
  "phd_git_checkout", "phd_git_create_pr", "phd_git_merge_pr", "phd_git_push_token",
  "phd_serve",
]);

// The scene format — mirror of the dashboard's SCENE_SPEC (src/lib/flow/scene.ts).
// >>> RULE: keep this in lock-step with that file when kinds/fields change.
const SCENE_SPEC = `Scene format: {"els":[...]}. Each element: {id, kind, x, y, w, h, text?, stroke?, fill?, path?, tag?}.
Shape kinds (code-name → shape): rect, ellipse/oval, diamond(decision), hexagon, cylinder(database), triangle, parallelogram(i/o), trapezoid, document(folded), star, cloud, actor(person), sticky/note(fill #fef3c7), text(no border), comment(speech bubble).
ARCHITECTURE ICON nodes — two catalogs:
 · vendor-neutral primitives: {kind:"icon", builtin:"server", text:"Label", w:76, h:92} — server, container, kubernetes, function, database, nosql, cache, bucket, queue, loadbalancer, cdn, gateway, dns, firewall, secret, monitoring, ai, user, browser…
 · GOOGLE CLOUD products (Google's REAL product artwork): {kind:"icon", gcp:"gcp:cloud_run", text:"Checkout API", w:76, h:92} — e.g. gcp:cloud_run, gcp:gke, gcp:cloud_sql, gcp:firestore, gcp:cloud_storage, gcp:bigquery, gcp:pubsub, gcp:cloud_load_balancing, gcp:vertex_ai, gcp:compute_engine, gcp:cloud_spanner, gcp:apigee, gcp:looker.
Use a gcp: icon whenever the diagram is a GCP architecture. Call phd_flow_icons for the FULL catalog (225 GCP products); the codes are identical on every install.
MIND-MAP use: make each node a file/module — text = short label, path = repo-relative file path (e.g. "src/lib/store/sqlite.ts"), tag = feature tag. Draw a dependency with an arrow whose from & to are two node ids (auto-routed; anim:true = flowing dashes).
table: cols:["Name","Type"] + rows:[["id","INT"]]. badge (status marker w=h=84): variant = warning|danger|pass|done|question.
Layout: y grows downward; boxes ~160-220 wide, ~90 tall; leave 100-160px gaps.
Example (a GCP architecture): {"els":[{"id":"lb","kind":"icon","builtin":"gcp-load-balancing","x":0,"y":0,"w":64,"h":64,"text":"HTTPS LB"},{"id":"run","kind":"icon","builtin":"gcp-cloud-run","x":220,"y":0,"w":64,"h":64,"text":"Checkout API","path":"src/app/api","tag":"api"},{"id":"db","kind":"icon","builtin":"gcp-cloud-sql","x":220,"y":200,"w":64,"h":64,"text":"Orders DB","tag":"data"},{"id":"e1","kind":"arrow","from":"lb","to":"run","anim":true},{"id":"e2","kind":"arrow","from":"run","to":"db","anim":true}]}`;

const READ_TOOLS = [
  { name: "phd_health", description: "Check the dashboard is reachable and see which storage backends are live.", inputSchema: { type: "object", properties: {} } },
  { name: "phd_guide", description: "Read the dashboard's Guide book (setup dev/non-dev, connecting Claude, the working loop/SOP that keeps context, and the full command + tool reference). Read this if you're unsure how to operate here or need to (re)load how this app works.", inputSchema: { type: "object", properties: {} } },
  { name: "phd_flow_icons", description: "List the mind-map/diagram ICON catalog — the exact code-names for a scene icon node: architecture primitives ({kind:\"icon\", builtin:\"server\"}) and 225 GOOGLE CLOUD products in Google's real artwork ({kind:\"icon\", gcp:\"gcp:cloud_run\"}). Optional `q` filters by product name. Call this BEFORE drawing an architecture diagram so you use real icon codes.", inputSchema: { type: "object", properties: { q: { type: "string", description: "filter by product name or code, e.g. \"bigquery\"" } } } },
  { name: "phd_work_prompt", description: "Get the project's STANDING PROMPT with a task/bug/requirement wrapped in it: §1 the standing instructions to follow BEFORE work, §2 the actual ask, §3 what 'done' means on this project. Pass `item` (e.g. \"#task34\" or \"#bug7\") to fill §2 from a pending ticket, or `requirement` for free text. Call this when you pick up work so a terse ticket still carries the project's full standard.", inputSchema: { type: "object", properties: { projectId: { type: "string" }, item: { type: "string", description: "a task/bug ref like #task34" }, requirement: { type: "string", description: "free-text ask (used when `item` is not given)" } }, required: ["projectId"] } },
  { name: "phd_set_work_prompt", description: "Update the project's standing prompt template — §1 (before work) and/or §3 (when work is done). Keep them current as the project's stack, rules and definition of done change. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, before: { type: "string" }, after: { type: "string" } }, required: ["projectId"] } },
  { name: "phd_resources", description: "List the team's CLOUD PRODUCT KNOWLEDGE — every product (Google's catalog + ones the user added) and whether it has use-case notes. Use `q` to search. Call this when planning a deployment or architecture so you know which products this team documents.", inputSchema: { type: "object", properties: { q: { type: "string" }, documented: { type: "boolean", description: "only products that have notes" } } } },
  { name: "phd_resource_doc", description: "Read ONE cloud product's use-case notes: what it is in plain language, WHEN to use it and — critically — WHEN NOT TO, plus how this team uses it. ALWAYS read this before recommending or deploying that product: it reflects how the product is actually used here, which generic vendor docs cannot tell you.", inputSchema: { type: "object", properties: { code: { type: "string", description: "product code, e.g. \"gcp:cloud_run\"" } }, required: ["code"] } },
  { name: "phd_add_resource", description: "Add a cloud product the built-in catalog doesn't have (a brand-new Google service, or another vendor) so it can be documented and used in diagrams. Then write its notes with phd_set_resource_doc. (write)", inputSchema: { type: "object", properties: { name: { type: "string" }, vendor: { type: "string", description: "code prefix, default \"gcp\"" } }, required: ["name"] } },
  { name: "phd_set_resource_doc", description: "Write a cloud product's use-case notes (markdown). Keep the headings 'What it is (in plain language)', 'When to use it', 'When NOT to use it', 'What we use it for here' — the skill reference is generated from them. Saving refreshes the reference Claude reads. (write)", inputSchema: { type: "object", properties: { code: { type: "string" }, markdown: { type: "string" } }, required: ["code", "markdown"] } },
  { name: "phd_list_projects", description: "List the codebases (projects) the user manages.", inputSchema: { type: "object", properties: {} } },
  { name: "phd_list_flows", description: "List the user's mind-maps / architecture diagrams (id, title, kind, element count).", inputSchema: { type: "object", properties: { projectId: { type: "string" } } } },
  { name: "phd_get_flow", description: "Get one mind-map's full scene JSON by id (read before extending it).", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "phd_list_boards", description: "List the user's kanban boards, each with `counts` — the per-lane totals INCLUDING the mirrored tasks and bugs — plus `cards` and `items` tallies, so you can see which board has work waiting without opening each one.", inputSchema: { type: "object", properties: { projectId: { type: "string" } } } },
  { name: "phd_get_board", description: "Get a board with its columns and cards by id. Columns run To do → Working on it → Testing → UAT → Done; a column with kind='uat' is where the human leaves feedback / requests rework. The board comes back COMPLETE: `cards`, the project's OPEN tasks/bugs/improvements as `items` — each with the `columnId` of the LANE it sits in, so a bug being worked on appears in 'Working on it' — and `counts`, the per-lane totals that ALREADY include those items, so never add them up yourself. Move an item between lanes with phd_move_item. Each card carries `moveCount` (how many times it shifted) and `appRef` — WHICH APP of a Frappe bench the work belongs to (null = the bench itself); the `items` carry `appRef` too. On a bench, read it before you start: it names the `apps/<app>` folder the work is about.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "phd_card_history", description: "A card's lifecycle trail — every column shift (with its purpose/remarks) and every UAT feedback note the human left, newest first. READ THIS before reworking a card: it's how the human's rework request reaches you.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "phd_get_project", description: "Get one project's full detail — metadata, tech stack, size, dir tree, and the auto feature↔dir map.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "phd_project_context", description: "ONE call to see everything going on in a project — call it FIRST when you (re)start work, and AGAIN after a context compaction, so you resume cold. Returns { project (+philosophies), summary, sop (read before touching code), workPrompt (§1 the standing instructions to run BEFORE work + §3 what 'done' means), frappeApps, recentLog (session-stamped), memory, tasks, issues, roadmap, boards, humanFeedback (UAT feedback/rework awaiting you), activity }. Each board is COMPLETE — columns, cards (with `moveCount` + `appRef`), the mirrored open tasks/bugs as `items` (each carrying the `columnId` of its lane), and per-lane `counts` that already include them. `summary.openTasks`/`openIssues` count EVERY app of a bench, so they agree with the board; `tasks`/`issues` stay scoped to `app`. >>> FRAPPE RESTRICTION: for a Frappe bench, `frappeApps.core` lists the DEFAULT Frappe apps — they are READ-ONLY: explore to understand the platform, but NEVER edit them or set them as the project. `frappeApps.owned` are the user's own apps (yours to change). An app is a Frappe default if its git remote is under the Frappe org (github.com/frappe/*) OR it's a known core app (`frappeApps.rule`). Pass `app` to scope sop + workPrompt to one bench app and get `activeAppReadOnly`. Always read this before acting; respect frappeApps.core; check humanFeedback for what the human asked you to fix.", inputSchema: { type: "object", properties: { id: { type: "string" }, app: { type: "string", description: "optional — a Frappe bench app name, to scope the SOP + work prompt to that app and flag whether it's read-only" } }, required: ["id"] } },
  { name: "phd_list_items", description: "List a project's tasks + issues (optionally kind=task|issue). On a FRAPPE BENCH pass `app` to list that app's items — with no `app` you get only the items filed against the bench itself, NOT every app's. Each item carries its `appRef`.", inputSchema: { type: "object", properties: { projectId: { type: "string" }, kind: { type: "string", enum: ["task", "issue"] }, app: { type: "string", description: "a Frappe bench app — the scope to list" } }, required: ["projectId"] } },
  { name: "phd_list_memory", description: "List a project's cloud-memory notes (markdown/rich text). Set removed=true to list REMOVED notes you can revive.", inputSchema: { type: "object", properties: { projectId: { type: "string" }, removed: { type: "boolean" } }, required: ["projectId"] } },
  { name: "phd_resolve_ref", description: "Resolve a human-friendly ref (#proj7 / #task34 / #bug34) to its entity.", inputSchema: { type: "object", properties: { ref: { type: "string" } }, required: ["ref"] } },
  { name: "phd_list_log", description: "List a project's AI/human working-log entries (newest first).", inputSchema: { type: "object", properties: { projectId: { type: "string" } }, required: ["projectId"] } },
  { name: "phd_list_sop", description: "List a project's SOP steps (read-before-touching-code checklist).", inputSchema: { type: "object", properties: { projectId: { type: "string" } }, required: ["projectId"] } },
  { name: "phd_list_assets", description: "List a project's uploaded assets (logo/icons/images/files).", inputSchema: { type: "object", properties: { projectId: { type: "string" }, folder: { type: "string" } }, required: ["projectId"] } },
  { name: "phd_list_folders", description: "List a project's asset folders (default assets/icons/live-codebase + custom).", inputSchema: { type: "object", properties: { projectId: { type: "string" } }, required: ["projectId"] } },
  { name: "phd_list_cheatsheets", description: "List a project's custom library cheatsheets. (The detected libraries with versions are in phd_get_project → libraries.)", inputSchema: { type: "object", properties: { projectId: { type: "string" } }, required: ["projectId"] } },
  { name: "phd_list_docs", description: "List a project's authored docs (optionally kind=dev|user). The project's OWN .md files + dirs missing a README are in phd_get_project → docs.", inputSchema: { type: "object", properties: { projectId: { type: "string" }, kind: { type: "string", enum: ["dev", "user"] } }, required: ["projectId"] } },
  { name: "phd_read_file", description: "Read one of a project's own doc files (its dir-wise README/.md) from disk — path is repo-relative (from phd_get_project → docs.files). Only .md/.txt.", inputSchema: { type: "object", properties: { projectId: { type: "string" }, path: { type: "string" } }, required: ["projectId", "path"] } },
  { name: "phd_list_drive", description: "List the workspace Drive — a folder's children (omit parent for the root). Returns { nodes, path }. Every node has a stable `id`: ALWAYS address folders/files by that id — `name` is a display label for the user and may change or repeat. Pass a folder's `id` as `parent` to descend, and as `parentId` when creating inside it.", inputSchema: { type: "object", properties: { parent: { type: "string", description: "folder node id; omit for root" } } } },
  { name: "phd_search_drive", description: "Search the whole Drive by name (case-insensitive substring). Returns { nodes } from across every folder — use each node's `id` (not its name) to open, reference, or write into it.", inputSchema: { type: "object", properties: { q: { type: "string", description: "name substring" } }, required: ["q"] } },
  { name: "phd_git_status", description: "Local git status of a project's repo (fast, read-only): branch, remote (host + web URL), upstream, ahead/behind counts, dirty tree + changed files, and the latest commit. `behind` may be stale until phd_git_fetch runs.", inputSchema: { type: "object", properties: { projectId: { type: "string" } }, required: ["projectId"] } },
  { name: "phd_git_log", description: "A project's commit history (newest first) — for version travel. Returns { commits:[{hash,short,subject,author,date}] }.", inputSchema: { type: "object", properties: { projectId: { type: "string" }, limit: { type: "number" } }, required: ["projectId"] } },
  { name: "phd_git_prs", description: "Open pull/merge requests for a project's GitHub/GitLab remote. Returns { forge (host, configured, hint), prs:[{number,title,author,head,base,url}] }. Needs GITHUB_TOKEN/GITLAB_TOKEN in the dashboard env; otherwise `forge.configured` is false with a hint.", inputSchema: { type: "object", properties: { projectId: { type: "string" } }, required: ["projectId"] } },
  { name: "phd_serve_status", description: "MONITOR a project's Frappe dev server (the supervised `bench start`). Returns { status: running|stopped|exited|conflict|idle, pid, startedAt, exitCode, conflicts (held ports+pids), freeCommand, message, lines (the recent streamed honcho/bench-start OUTPUT) }. Poll this to watch the server boot, tail its logs, or see why it exited — including a boot failure like a Python import error. Read-only.", inputSchema: { type: "object", properties: { projectId: { type: "string" } }, required: ["projectId"] } },
  { name: "phd_run_status", description: "MONITOR the project's current/last command job (bench update/migrate/build/backup/restore/install, or a bootstrap) started via the dashboard. Returns { status: running|done|failed|skipped|idle, phase, stepIndex/totalSteps, lines (streamed output), manualSteps, error }. Poll while running to tail the output. Read-only — this does NOT start anything.", inputSchema: { type: "object", properties: { projectId: { type: "string" } }, required: ["projectId"] } },
  { name: "phd_list_ports", description: "List every LISTENING localhost port on this machine, each classified `protected` (a system/infra service — DB, cache, OS daemon, or anything not owned by the user / outside their home) or not (a dev server the user hosts). Fields: port, pid, command, user, cwd, purpose, protected, reason. Read-only — use it to see what's holding a port before freeing it.", inputSchema: { type: "object", properties: {}, required: [] } },
];
const WRITE_TOOL_DEFS = [
  { name: "phd_create_flow", description: `Create a NEW mind-map / architecture diagram — map a codebase's connected file paths with feature tags, or an infrastructure/architecture diagram with icons. (write — needs PHD_MCP_WRITE=1)

DRAW IT WELL (avoid common mistakes):
1. Call phd_flow_icons FIRST if drawing infrastructure — use only real \`builtin\` codes; a wrong code renders a generic box.
2. Every arrow's \`from\` and \`to\` MUST be the exact \`id\` of an existing node (not its text) — a mismatch is rejected. The arrow points AT \`to\`.
3. Lay it out so it reads: left→right or top→down flow, ~160-220px node gaps, don't overlap boxes. y grows downward.
4. Give each node a short \`text\` label; for code nodes add \`path\` (repo file) + \`tag\` (feature). Use icon nodes (w=h≈64) for services, shapes for logic (diamond=decision, cylinder=db).
5. The human can drag nodes, edit labels, and RETARGET arrows afterwards — but get the connections right the first time.
${SCENE_SPEC}`, inputSchema: { type: "object", properties: { title: { type: "string" }, kind: { type: "string", enum: ["mindmap", "architecture", "flow"] }, scene: { description: "the scene as a JSON object or string (see the format above)" }, projectId: { type: "string", description: "attach the map to a project so it shows on that project's Mind-maps tab" } }, required: ["title", "scene"] } },
  { name: "phd_update_flow", description: "Replace an existing mind-map's scene (same format + rules as phd_create_flow). ALWAYS read it first with phd_get_flow, then send the FULL new scene (this replaces, not merges). Keep node ids stable so arrows stay valid. (write)", inputSchema: { type: "object", properties: { id: { type: "string" }, scene: { description: "the full new scene (replaces the old one)" } }, required: ["id", "scene"] } },
  { name: "phd_create_board", description: "Create a kanban board (seeded with To do / Working on it / Testing / UAT / Done). (write)", inputSchema: { type: "object", properties: { title: { type: "string" }, projectId: { type: "string" } }, required: ["title"] } },
  { name: "phd_add_card", description: "Add a card to a board column. Use phd_get_board to find a columnId. `body` is the card's description — rich text (sanitized HTML; may embed <img src=\"/api/uploads/…\">), shown when the user clicks the card. tags are feature tags. On a FRAPPE BENCH always pass `app` — a bench holds many apps behind one board, and a card that does not name its app leaves the next session guessing which one to open. (write)", inputSchema: { type: "object", properties: { columnId: { type: "string" }, title: { type: "string" }, body: { type: "string" }, tags: { type: "array", items: { type: "string" } }, app: { type: "string", description: "the Frappe bench app this work belongs to (omit for a non-Frappe project, or for the bench itself)" } }, required: ["columnId", "title"] } },
  { name: "phd_briefing", description: "THE MISSION for a project (or one Frappe bench app): its SOP, the CONNECTED projects/apps with real folder paths, and §1/§3 of the standing prompt — composed live. Call it when you start work, or any time you are unsure what the rules here are. Same payload phd_move_card hands back, so there is one answer either way. Pass `app` for a Frappe bench app. (read)", inputSchema: { type: "object", properties: { id: { type: "string" }, app: { type: "string" } }, required: ["id"] } },
  { name: "phd_connections", description: "APP-WISE CONNECTED PROJECTS for a Frappe bench — what each app of the bench works with, and who works with this project, each resolved to a real folder path. `app` narrows it to one app of the bench. Outbound rows are this bench reaching out; inbound rows are another bench's app reaching in. Read a connected project before changing anything that crosses the boundary (a shared API shape, payload, column, event name or config key). (read)", inputSchema: { type: "object", properties: { id: { type: "string" }, app: { type: "string" } }, required: ["id"] } },
  { name: "phd_connect_app", description: "Connect ONE APP of a Frappe bench to another project — Frappe projects only (a single-codebase project uses project groups instead). `app` must be a real app in this bench; `connectedApp` names the far app when the other project is a bench too. `role` is what the other one IS to this app; `note` is what they share. The path then travels with every prompt, SOP copy and briefing. (write)", inputSchema: { type: "object", properties: { id: { type: "string", description: "the bench project" }, app: { type: "string", description: "which app of this bench is connecting" }, connectedId: { type: "string", description: "the project it works with" }, connectedApp: { type: "string" }, role: { type: "string" }, note: { type: "string" } }, required: ["id", "app", "connectedId"] } },
  { name: "phd_move_card", description: "Move a card to a column at a position (0 = top). Pass `note` to record WHY (the purpose/remarks) on the card's history — do this as you advance work through the lanes. >>> The response carries a `briefing`: the project's SOP, the CONNECTED projects/apps with their real folder paths, and §1/§3 of the standing prompt. READ IT — it is the mission for the work you just claimed, composed live. If a change you are about to make crosses into a connected project, open that path and say what would break there. (write)", inputSchema: { type: "object", properties: { id: { type: "string" }, toColumnId: { type: "string" }, toPosition: { type: "number" }, note: { type: "string", description: "purpose/remarks for this shift" }, app: { type: "string", description: "optional — a Frappe bench app, to scope the returned briefing to it; it already defaults to the CARD'S OWN app, so pass this only to override" } }, required: ["id", "toColumnId"] } },
  { name: "phd_create_project", description: "Create a project (a codebase to manage). Auto-creates its board. Name must be unique; set rootPath to enable indexing. (write)", inputSchema: { type: "object", properties: { name: { type: "string" }, rootPath: { type: "string" } }, required: ["name"] } },
  { name: "phd_index_project", description: "Run the indexer on a project: walk its rootPath → size, tech stack, dir tree (bubble), feature↔dir map. This is the automation that keeps the map current — prefer it over hand-describing the structure. (write)", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "phd_raise_item", description: "Raise a task or issue on a project. body is rich text (markdown/HTML, sanitized). dirRef = the module/dir/section it concerns. Pass `sessionId` (your Claude session) so the auto-log line is attributable. Returns a #ref (task34 / bug34). (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, kind: { type: "string", enum: ["task", "issue"] }, title: { type: "string" }, body: { type: "string" }, dirRef: { type: "string" }, sessionId: { type: "string" }, app: { type: "string", description: "on a Frappe bench, the app this work is in — omit for the bench itself" } }, required: ["projectId", "kind", "title"] } },
  { name: "phd_log", description: "Append a working-log entry to a project — log EVERY small change as you make it (what + why), rich text / markdown, any language, so the human sees progress and a future session can resume. ALWAYS pass `sessionId` = your Claude session id (find it from your session/transcript). (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, action: { type: "string" }, actor: { type: "string" }, sessionId: { type: "string", description: "your Claude session id — always include it" } }, required: ["projectId", "action"] } },
  { name: "phd_add_sop", description: "Add a numbered SOP step to a project (read-before-touching-code). `text` is markdown (headings, lists, code, links — rendered). dirRef + skillRef point at the directory and skill it needs. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, text: { type: "string" }, dirRef: { type: "string" }, skillRef: { type: "string" } }, required: ["projectId", "text"] } },
  { name: "phd_set_item_status", description: "Set a task/issue status: open, closed, or resolved. (write)", inputSchema: { type: "object", properties: { id: { type: "string" }, status: { type: "string", enum: ["open", "closed", "resolved"] } }, required: ["id", "status"] } },
  { name: "phd_set_item_app", description: "Re-file a task/issue/improvement under a different app of a Frappe bench — pass an empty `app` for the bench itself. Use it when an item was raised against the wrong app (easy to do: it inherits whatever scope was showing), because the app decides the folder, SOP and connections the briefing hands back. (write)", inputSchema: { type: "object", properties: { id: { type: "string" }, app: { type: "string", description: "the bench app to file it under; \"\" = the bench itself" } }, required: ["id", "app"] } },
  { name: "phd_move_item", description: "Move a task/issue/improvement to a board LANE — the same discipline a card follows. A raised item sits in To do until you move it, so if you start work on a bug, MOVE IT to 'Working on it' (then Testing, then UAT) or the board shows nothing happening. Get the lane id from phd_get_board. Its status is untouched — the lane says where the work is, the status says whether it is still open. The response carries the same `briefing` a card move returns, scoped to the item's app. (write)", inputSchema: { type: "object", properties: { id: { type: "string" }, toColumnId: { type: "string", description: "the lane to move it to; \"\" sends it back to To do" } }, required: ["id", "toColumnId"] } },
  { name: "phd_add_memory", description: "Add a durable note to a project's cloud memory (non-obvious facts to remember) — do this as you learn them, non-negotiable like logging. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, content: { type: "string" }, author: { type: "string" } }, required: ["projectId", "content"] } },
  { name: "phd_delete_memory", description: "Remove a cloud-memory note. Soft delete — it can be revived with phd_revive_memory, so prune freely. (write)", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "phd_revive_memory", description: "Bring back a removed cloud-memory note (undo a phd_delete_memory). Find the id via phd_list_memory with removed=true. (write)", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "phd_add_roadmap", description: "Add a roadmap / upcoming-feature item to a project. status = planned|in_progress|done. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, title: { type: "string" }, detail: { type: "string" }, status: { type: "string", enum: ["planned", "in_progress", "done"] } }, required: ["projectId", "title"] } },
  { name: "phd_update_project", description: "Update a project's metadata: **repoUrl** (the canonical git repo for push/PRs), description, githubUrl, gitlabUrl, homepage, setupGuide, and its **aiPhilosophy** (how the AI should work here), **uiPhilosophy** (look & feel), **brandColor** (hex). (write)", inputSchema: { type: "object", properties: { id: { type: "string" }, repoUrl: { type: "string" }, description: { type: "string" }, githubUrl: { type: "string" }, gitlabUrl: { type: "string" }, homepage: { type: "string" }, setupGuide: { type: "string" }, aiPhilosophy: { type: "string" }, uiPhilosophy: { type: "string" }, brandColor: { type: "string" } }, required: ["id"] } },
  { name: "phd_add_folder", description: "Create an asset folder in a project. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, path: { type: "string" } }, required: ["projectId", "path"] } },
  { name: "phd_set_icon", description: "Assign an uploaded icon (assetId from phd_list_assets) to a scope+key — scope = module|section|option, key = a module/section name or an option like back/post/like. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, scope: { type: "string", enum: ["module", "section", "option"] }, key: { type: "string" }, assetId: { type: "string" } }, required: ["projectId", "scope", "key", "assetId"] } },
  { name: "phd_tag_asset", description: "Set an asset's searchable tags (replaces the list). (write)", inputSchema: { type: "object", properties: { assetId: { type: "string" }, tags: { type: "array", items: { type: "string" } } }, required: ["assetId", "tags"] } },
  { name: "phd_set_palette", description: "Replace a project's colour palette. palette = [{name, color(hex)}]. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, palette: { type: "array", items: { type: "object", properties: { name: { type: "string" }, color: { type: "string" } } } } }, required: ["projectId", "palette"] } },
  { name: "phd_set_cheatsheet", description: "Write a version-specific cheatsheet (markdown) for a library the project uses — key methods for the EXACT version detected (see phd_get_project → libraries). Overrides the bundled default. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, library: { type: "string" }, content: { type: "string" }, version: { type: "string" } }, required: ["projectId", "library", "content"] } },
  { name: "phd_drive_folder", description: "Create a folder in the workspace Drive (omit parentId for the root). (write)", inputSchema: { type: "object", properties: { parentId: { type: "string" }, name: { type: "string" } }, required: ["name"] } },
  { name: "phd_add_drive_doc", description: "Create or overwrite a markdown doc in the Drive (the MD store). Upserts on (parent,name). (write)", inputSchema: { type: "object", properties: { parentId: { type: "string" }, name: { type: "string" }, content: { type: "string" } }, required: ["name", "content"] } },
  { name: "phd_add_doc", description: "Add an authored documentation page (markdown) to a project — kind = dev (developer docs) or user (user-facing guide). Write user documentation as you build features. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, kind: { type: "string", enum: ["dev", "user"] }, title: { type: "string" }, content: { type: "string" } }, required: ["projectId", "kind", "title", "content"] } },
  { name: "phd_set_structure", description: "Generate the project's CREATIVE structure map — group its folders into logical zones (e.g. 'UI layer', 'Data layer', 'API') per your understanding, each zone a colour, each folder a short purpose. Read phd_get_project (dirTree/features/depGraph) first. This is a creative view, not the mechanical dir bubble. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, summary: { type: "string", description: "one-paragraph overview of the architecture" }, groups: { type: "array", items: { type: "object", properties: { name: { type: "string" }, color: { type: "string", description: "hex e.g. #4f46e5" }, summary: { type: "string" }, nodes: { type: "array", items: { type: "object", properties: { path: { type: "string" }, label: { type: "string" }, purpose: { type: "string" } } } } } } } }, required: ["projectId", "groups"] } },
  { name: "phd_git_fetch", description: "Fetch a project's remote and return fresh git status — run this to see if there are commits to PULL (`behind` > 0). Read-only to the working tree; needs the user's ambient git auth for private remotes. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" } }, required: ["projectId"] } },
  { name: "phd_git_pull", description: "Pull a project's repo, FAST-FORWARD ONLY (refuses to auto-merge). Uses the user's ambient git auth. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" } }, required: ["projectId"] } },
  { name: "phd_git_push", description: "Push a project's current branch to its remote (ambient git auth; fails fast if none). (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" } }, required: ["projectId"] } },
  { name: "phd_git_checkout", description: "Time-travel a project's repo: checkout a commit / tag / branch (detached HEAD for a commit). Refuses unsafe refs; fails if the tree is dirty. Checkout the branch name to return. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, ref: { type: "string", description: "commit hash / tag / branch" } }, required: ["projectId", "ref"] } },
  { name: "phd_git_create_pr", description: "Open a pull/merge request from the project's CURRENT branch into `base` (default main). Needs GITHUB_TOKEN/GITLAB_TOKEN in the env. Push the branch first. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, title: { type: "string" }, base: { type: "string" }, body: { type: "string" } }, required: ["projectId", "title", "base"] } },
  { name: "phd_git_merge_pr", description: "Merge a pull/merge request by number. method = squash (default) | merge | rebase. Uses the project's assigned credential (Settings/Git tab) or an env token. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, number: { type: "number" }, method: { type: "string", enum: ["squash", "merge", "rebase"] } }, required: ["projectId", "number"] } },
  { name: "phd_git_push_token", description: "Push the project's current branch to its repository URL using its ASSIGNED forge credential (the user connects tokens in Settings and assigns one per project). No ambient git auth needed. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" } }, required: ["projectId"] } },
  { name: "phd_serve", description: "CONTROL a project's Frappe dev server (the supervised `bench start`). action = start | restart | stop | free-start. `free-start` first KILLS whatever holds the bench's redis ports (13000/11000) then starts fresh — use it when phd_serve_status returns status:\"conflict\". Returns the new server state immediately (status/pid/lines); then POLL phd_serve_status to MONITOR the boot + tail its output. One dev server per project. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, action: { type: "string", enum: ["start", "restart", "stop", "free-start"] } }, required: ["projectId", "action"] } },
  { name: "phd_kill_port", description: "Free a localhost port by killing the process the USER hosts on it (SIGTERM then SIGKILL). >>> SAFETY: refuses any port `phd_list_ports` marks `protected` (a DB/cache/OS service, or one not owned by the user) — the server re-checks, so this can only ever end a user's own dev server. Call phd_list_ports first to confirm the port is yours. (write)", inputSchema: { type: "object", properties: { port: { type: "number" } }, required: ["port"] } },
];
const TOOLS = WRITE_ENABLED ? [...READ_TOOLS, ...WRITE_TOOL_DEFS] : READ_TOOLS;

async function api(method, endpoint, body) {
  const { url, token } = cfg();
  const res = await fetch(url + endpoint, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`dashboard ${method} ${endpoint} → ${res.status}: ${text.slice(0, 300)}`);
  return text;
}

async function call(name, args = {}) {
  if (WRITE_TOOLS.has(name) && !WRITE_ENABLED) throw new Error("Writes are disabled. Restart this MCP server with PHD_MCP_WRITE=1 to allow creating mind-maps/boards.");
  switch (name) {
    case "phd_health": return api("GET", "/api/health");
    case "phd_guide": return api("GET", "/api/guide?format=md");
    case "phd_flow_icons": return api("GET", "/api/flow/icons?format=list" + (args.q ? `&q=${encodeURIComponent(args.q)}` : ""));
    case "phd_work_prompt": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/template?format=md&compose=1&` + new URLSearchParams({ ...(args.item ? { item: args.item } : {}), ...(args.requirement ? { requirement: args.requirement } : {}) }));
    case "phd_set_work_prompt": return api("PUT", `/api/projects/${encodeURIComponent(args.projectId)}/template`, { before: args.before, after: args.after });
    case "phd_resources": return api("GET", "/api/resources?" + new URLSearchParams({ ...(args.q ? { q: args.q } : {}), ...(args.documented ? { documented: "1" } : {}) }));
    case "phd_resource_doc": return api("GET", `/api/resources/${encodeURIComponent(args.code)}?format=md`);
    case "phd_add_resource": return api("POST", "/api/resources", { name: args.name, vendor: args.vendor });
    case "phd_set_resource_doc": return api("PUT", `/api/resources/${encodeURIComponent(args.code)}`, { markdown: args.markdown });
    case "phd_list_projects": return api("GET", "/api/projects");
    case "phd_list_flows": return api("GET", "/api/flows" + (args.projectId ? `?projectId=${encodeURIComponent(args.projectId)}` : ""));
    case "phd_get_flow": return api("GET", `/api/flows/${encodeURIComponent(args.id)}`);
    case "phd_list_boards": return api("GET", "/api/boards" + (args.projectId ? `?projectId=${encodeURIComponent(args.projectId)}` : ""));
    case "phd_get_board": return api("GET", `/api/boards/${encodeURIComponent(args.id)}`);
    case "phd_card_history": return api("GET", `/api/cards/${encodeURIComponent(args.id)}/history`);
    case "phd_create_flow": return api("POST", "/api/flows", { title: args.title, kind: args.kind || "mindmap", scene: args.scene, projectId: args.projectId });
    case "phd_update_flow": return api("PUT", `/api/flows/${encodeURIComponent(args.id)}`, { scene: args.scene });
    case "phd_create_board": return api("POST", "/api/boards", { title: args.title, projectId: args.projectId });
    case "phd_add_card": return api("POST", "/api/cards", { columnId: args.columnId, title: args.title, body: args.body, tags: args.tags, app: args.app });
    case "phd_briefing": return api("GET", `/api/projects/${encodeURIComponent(args.id)}/briefing${args.app ? "?app=" + encodeURIComponent(args.app) : ""}`);
    case "phd_connections": return api("GET", `/api/projects/${encodeURIComponent(args.id)}/connections${args.app ? "?app=" + encodeURIComponent(args.app) : ""}`);
    case "phd_connect_app": return api("POST", `/api/projects/${encodeURIComponent(args.id)}/connections`, { app: args.app, connectedId: args.connectedId, connectedApp: args.connectedApp, role: args.role, note: args.note });
    case "phd_move_card": return api("PATCH", `/api/cards/${encodeURIComponent(args.id)}`, { toColumnId: args.toColumnId, toPosition: args.toPosition ?? 0, note: args.note, app: args.app });
    case "phd_get_project": return api("GET", `/api/projects/${encodeURIComponent(args.id)}`);
    case "phd_project_context": return api("GET", `/api/projects/${encodeURIComponent(args.id)}/context${args.app ? "?app=" + encodeURIComponent(args.app) : ""}`);
    case "phd_serve_status": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/serve`);
    case "phd_run_status": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/run`);
    case "phd_serve": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/serve`, { action: args.action });
    case "phd_list_ports": return api("GET", "/api/ports");
    case "phd_kill_port": return api("POST", "/api/ports/kill", { port: args.port });
    case "phd_list_items": {
      const qs = [args.kind ? `kind=${encodeURIComponent(args.kind)}` : "", args.app ? `app=${encodeURIComponent(args.app)}` : ""].filter(Boolean).join("&");
      return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/items${qs ? `?${qs}` : ""}`);
    }
    case "phd_list_memory": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/memory` + (args.removed ? "?trash=1" : ""));
    case "phd_resolve_ref": return api("GET", `/api/ref/${encodeURIComponent(String(args.ref).replace(/^#/, ""))}`);
    case "phd_list_log": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/log`);
    case "phd_list_sop": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/sop`);
    case "phd_log": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/log`, { action: args.action, actor: args.actor || "ai", sessionId: args.sessionId || process.env.CLAUDE_SESSION_ID || process.env.PHD_SESSION_ID || null, app: args.app });
    case "phd_add_sop": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/sop`, { text: args.text, dirRef: args.dirRef, skillRef: args.skillRef });
    case "phd_list_assets": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/assets` + (args.folder ? `?folder=${encodeURIComponent(args.folder)}` : ""));
    case "phd_list_folders": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/folders`);
    case "phd_update_project": return api("PATCH", `/api/projects/${encodeURIComponent(args.id)}`, { repoUrl: args.repoUrl, description: args.description, githubUrl: args.githubUrl, gitlabUrl: args.gitlabUrl, homepage: args.homepage, setupGuide: args.setupGuide, aiPhilosophy: args.aiPhilosophy, uiPhilosophy: args.uiPhilosophy, brandColor: args.brandColor });
    case "phd_add_folder": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/folders`, { path: args.path });
    case "phd_set_icon": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/icons`, { scope: args.scope, key: args.key, assetId: args.assetId });
    case "phd_tag_asset": return api("PATCH", `/api/assets/${encodeURIComponent(args.assetId)}`, { tags: args.tags });
    case "phd_set_palette": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/palette`, { palette: args.palette });
    case "phd_list_cheatsheets": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/cheatsheets`);
    case "phd_set_cheatsheet": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/cheatsheets`, { library: args.library, content: args.content, version: args.version });
    case "phd_set_structure": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/structure`, { summary: args.summary, groups: args.groups, by: "ai" });
    case "phd_list_docs": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/docs` + (args.kind ? `?kind=${args.kind}` : ""));
    case "phd_read_file": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/file?path=${encodeURIComponent(args.path)}`);
    case "phd_add_doc": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/docs`, { kind: args.kind, title: args.title, content: args.content });
    case "phd_list_drive": return api("GET", "/api/drive" + (args.parent ? `?parent=${encodeURIComponent(args.parent)}` : ""));
    case "phd_search_drive": return api("GET", `/api/drive/search?q=${encodeURIComponent(args.q || "")}`);
    case "phd_drive_folder": return api("POST", "/api/drive/folder", { parentId: args.parentId, name: args.name });
    case "phd_add_drive_doc": return api("POST", "/api/drive/doc", { parentId: args.parentId, name: args.name, content: args.content });
    case "phd_git_status": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/git`);
    case "phd_git_fetch": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/git`, { action: "fetch" });
    case "phd_git_pull": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/git`, { action: "pull" });
    case "phd_git_push": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/git`, { action: "push" });
    case "phd_git_log": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/git/log${args.limit ? `?limit=${args.limit}` : ""}`);
    case "phd_git_prs": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/git/prs`);
    case "phd_git_checkout": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/git`, { action: "checkout", ref: args.ref });
    case "phd_git_create_pr": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/git`, { action: "pr-create", title: args.title, base: args.base, prBody: args.body });
    case "phd_git_merge_pr": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/git`, { action: "pr-merge", number: args.number, method: args.method });
    case "phd_git_push_token": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/git`, { action: "push-token" });
    case "phd_create_project": return api("POST", "/api/projects", { name: args.name, rootPath: args.rootPath });
    case "phd_index_project": {
      // Indexing is a non-blocking job on the server; poll it to completion so the
      // tool returns the final result synchronously to the model.
      const pid = encodeURIComponent(args.id);
      await api("POST", `/api/projects/${pid}/index`);
      for (let i = 0; i < 240; i++) {
        const job = JSON.parse(await api("GET", `/api/projects/${pid}/index`));
        if (job.status === "done") return JSON.stringify(job.result || job);
        if (job.status === "failed") throw new Error(job.error || "indexing failed");
        await new Promise((r) => setTimeout(r, 1000));
      }
      return "indexing is still running — check GET /api/projects/{id}/index later.";
    }
    case "phd_raise_item": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/items`, { kind: args.kind, title: args.title, body: args.body, dirRef: args.dirRef, sessionId: args.sessionId || process.env.CLAUDE_SESSION_ID || process.env.PHD_SESSION_ID || null });
    case "phd_set_item_status": return api("PATCH", `/api/items/${encodeURIComponent(args.id)}`, { status: args.status });
    case "phd_set_item_app": return api("PATCH", `/api/items/${encodeURIComponent(args.id)}`, { app: args.app ?? "" });
    case "phd_move_item": return api("PATCH", `/api/items/${encodeURIComponent(args.id)}`, { toColumnId: args.toColumnId ?? "" });
    case "phd_add_memory": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/memory`, { content: args.content, author: args.author });
    case "phd_delete_memory": return api("DELETE", `/api/memory/${encodeURIComponent(args.id)}`);
    case "phd_revive_memory": return api("POST", `/api/memory/${encodeURIComponent(args.id)}/revive`, {});
    case "phd_add_roadmap": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/roadmap`, { title: args.title, detail: args.detail, status: args.status });
    default: throw new Error(`Unknown tool: ${name}`);
  }
}

const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");

async function handle(msg) {
  const { id, method, params } = msg;
  try {
    if (method === "initialize") return send({ jsonrpc: "2.0", id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "the-phd-engineer", version: "0.1.0" } } });
    if (method === "notifications/initialized") return;
    if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    if (method === "tools/call") {
      const text = await call(params.name, params.arguments || {});
      return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
    }
    if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (e) {
    log("error:", e.message);
    if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32000, message: e.message } });
  }
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const s = line.trim();
  if (!s) return;
  let msg; try { msg = JSON.parse(s); } catch { return; }
  handle(msg);
});
log("the-phd-engineer MCP server ready");
