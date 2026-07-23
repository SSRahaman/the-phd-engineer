#!/usr/bin/env node
/**
 * the-phd-engineer — MCP server. A dependency-free stdio JSON-RPC 2.0 server that
 * exposes the-phd-engineer-project-dashboard's REST API as Claude tools, so an
 * agent can read and build mind-maps and boards. Works against a LOCAL or a
 * HOSTED dashboard — it only needs the base URL + an API key.
 *
 * Config resolution (first match wins):
 *   env PHD_DASHBOARD_URL + PHD_API_TOKEN
 *   ~/.the-phd-engineer/config.json  { "dashboardUrl": "...", "apiToken": "..." }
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
  let url = process.env.PHD_DASHBOARD_URL || "";
  let token = process.env.PHD_API_TOKEN || "";
  const file = path.join(homedir(), ".the-phd-engineer", "config.json");
  if ((!url || !token) && existsSync(file)) {
    try {
      const c = JSON.parse(readFileSync(file, "utf8"));
      url = url || c.dashboardUrl || "";
      token = token || c.apiToken || "";
    } catch { /* ignore — fall through to the clear error below */ }
  }
  if (!url) throw new Error("no dashboard URL — set PHD_DASHBOARD_URL or run the skill's install prompt (writes ~/.the-phd-engineer/config.json).");
  return { url: url.replace(/\/+$/, ""), token };
}
let CFG;
const cfg = () => (CFG ??= loadConfig());

const WRITE_ENABLED = process.env.PHD_MCP_WRITE === "1";
const WRITE_TOOLS = new Set([
  "phd_create_flow", "phd_update_flow", "phd_create_board", "phd_add_card", "phd_move_card",
  "phd_create_project", "phd_index_project", "phd_raise_item", "phd_set_item_status",
  "phd_add_memory", "phd_add_roadmap", "phd_log", "phd_add_sop",
  "phd_update_project", "phd_add_folder", "phd_set_icon", "phd_tag_asset", "phd_set_palette",
  "phd_set_cheatsheet", "phd_set_structure", "phd_add_doc",
  "phd_drive_folder", "phd_add_drive_doc",
  "phd_git_fetch", "phd_git_pull", "phd_git_push",
  "phd_git_checkout", "phd_git_create_pr", "phd_git_merge_pr",
]);

// The scene format — mirror of the dashboard's SCENE_SPEC (src/lib/flow/scene.ts).
// >>> RULE: keep this in lock-step with that file when kinds/fields change.
const SCENE_SPEC = `Scene format: {"els":[...]}. Each element: {id, kind, x, y, w, h, text?, stroke?, fill?, path?, tag?}.
MIND-MAP use: each node is a file/module — text = short label, path = repo-relative file path (e.g. "src/lib/store/sqlite.ts"), tag = feature tag (e.g. "storage"). A dependency is an arrow whose from & to are two node ids (auto-routed).
Shape kinds: rect, ellipse, diamond, hexagon, cylinder(database), sticky, text, and arrow/line (from+to). anim:true = animated dashes.
Layout: y grows downward; boxes ~200 wide, ~90 tall; leave 120px gaps.
Example: {"els":[{"id":"a","kind":"rect","x":0,"y":0,"w":200,"h":90,"text":"SqliteStore","path":"src/lib/store/sqlite.ts","tag":"storage"},{"id":"b","kind":"cylinder","x":0,"y":220,"w":200,"h":100,"text":"phd.db","tag":"storage"},{"id":"e1","kind":"arrow","from":"a","to":"b","anim":true}]}`;

const READ_TOOLS = [
  { name: "phd_health", description: "Check the dashboard is reachable and see which storage backends are live.", inputSchema: { type: "object", properties: {} } },
  { name: "phd_list_projects", description: "List the codebases (projects) the user manages.", inputSchema: { type: "object", properties: {} } },
  { name: "phd_list_flows", description: "List the user's mind-maps / architecture diagrams (id, title, kind, element count).", inputSchema: { type: "object", properties: { projectId: { type: "string" } } } },
  { name: "phd_get_flow", description: "Get one mind-map's full scene JSON by id (read before extending it).", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "phd_list_boards", description: "List the user's kanban boards.", inputSchema: { type: "object", properties: { projectId: { type: "string" } } } },
  { name: "phd_get_board", description: "Get a board with its columns and cards by id. Columns run To do → Working on it → Testing → UAT → Done; a column with kind='uat' is where the human leaves feedback / requests rework. Each card carries `moveCount` (how many times it shifted).", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "phd_card_history", description: "A card's lifecycle trail — every column shift (with its purpose/remarks) and every UAT feedback note the human left, newest first. READ THIS before reworking a card: it's how the human's rework request reaches you.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "phd_get_project", description: "Get one project's full detail — metadata, tech stack, size, dir tree, and the auto feature↔dir map.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "phd_project_context", description: "ONE call to see everything going on in a project — call it FIRST when you (re)start work so you can resume cold. Returns { project (+philosophies), summary, sop (read before touching code), recentLog (session-stamped), memory, tasks, issues, roadmap, boards (columns+cards+moveCount), humanFeedback (UAT feedback/rework awaiting you), activity }. Read this before acting; check `humanFeedback` for what the human asked you to fix.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "phd_list_items", description: "List a project's tasks + issues (optionally kind=task|issue).", inputSchema: { type: "object", properties: { projectId: { type: "string" }, kind: { type: "string", enum: ["task", "issue"] } }, required: ["projectId"] } },
  { name: "phd_list_memory", description: "List a project's cloud-memory notes (markdown).", inputSchema: { type: "object", properties: { projectId: { type: "string" } }, required: ["projectId"] } },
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
];
const WRITE_TOOL_DEFS = [
  { name: "phd_create_flow", description: `Create a NEW mind-map / architecture diagram — e.g. map a codebase's connected file paths with feature tags so it's understandable at a glance. (write — needs PHD_MCP_WRITE=1)\n${SCENE_SPEC}`, inputSchema: { type: "object", properties: { title: { type: "string" }, kind: { type: "string", enum: ["mindmap", "architecture", "flow"] }, scene: { description: "the scene as a JSON object or string" }, projectId: { type: "string" } }, required: ["title", "scene"] } },
  { name: "phd_update_flow", description: "Replace an existing mind-map's scene (same format as phd_create_flow). Read it first with phd_get_flow to extend it. (write)", inputSchema: { type: "object", properties: { id: { type: "string" }, scene: { description: "the full new scene" } }, required: ["id", "scene"] } },
  { name: "phd_create_board", description: "Create a kanban board (seeded with To do / Working on it / Testing / UAT / Done). (write)", inputSchema: { type: "object", properties: { title: { type: "string" }, projectId: { type: "string" } }, required: ["title"] } },
  { name: "phd_add_card", description: "Add a card to a board column. Use phd_get_board to find a columnId. `body` is the card's description — rich text (sanitized HTML; may embed <img src=\"/api/uploads/…\">), shown when the user clicks the card. tags are feature tags. (write)", inputSchema: { type: "object", properties: { columnId: { type: "string" }, title: { type: "string" }, body: { type: "string" }, tags: { type: "array", items: { type: "string" } } }, required: ["columnId", "title"] } },
  { name: "phd_move_card", description: "Move a card to a column at a position (0 = top). Pass `note` to record WHY (the purpose/remarks) on the card's history — do this as you advance work through the lanes. (write)", inputSchema: { type: "object", properties: { id: { type: "string" }, toColumnId: { type: "string" }, toPosition: { type: "number" }, note: { type: "string", description: "purpose/remarks for this shift" } }, required: ["id", "toColumnId"] } },
  { name: "phd_create_project", description: "Create a project (a codebase to manage). Auto-creates its board. Name must be unique; set rootPath to enable indexing. (write)", inputSchema: { type: "object", properties: { name: { type: "string" }, rootPath: { type: "string" } }, required: ["name"] } },
  { name: "phd_index_project", description: "Run the indexer on a project: walk its rootPath → size, tech stack, dir tree (bubble), feature↔dir map. This is the automation that keeps the map current — prefer it over hand-describing the structure. (write)", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "phd_raise_item", description: "Raise a task or issue on a project. body is rich text (markdown/HTML, sanitized). dirRef = the module/dir/section it concerns. Pass `sessionId` (your Claude session) so the auto-log line is attributable. Returns a #ref (task34 / bug34). (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, kind: { type: "string", enum: ["task", "issue"] }, title: { type: "string" }, body: { type: "string" }, dirRef: { type: "string" }, sessionId: { type: "string" } }, required: ["projectId", "kind", "title"] } },
  { name: "phd_log", description: "Append a working-log entry to a project — log EVERY small change as you make it (what + why), rich text / markdown, any language, so the human sees progress and a future session can resume. ALWAYS pass `sessionId` = your Claude session id (find it from your session/transcript). (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, action: { type: "string" }, actor: { type: "string" }, sessionId: { type: "string", description: "your Claude session id — always include it" } }, required: ["projectId", "action"] } },
  { name: "phd_add_sop", description: "Add a numbered SOP step to a project (read-before-touching-code). `text` is markdown (headings, lists, code, links — rendered). dirRef + skillRef point at the directory and skill it needs. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, text: { type: "string" }, dirRef: { type: "string" }, skillRef: { type: "string" } }, required: ["projectId", "text"] } },
  { name: "phd_set_item_status", description: "Set a task/issue status: open, closed, or resolved. (write)", inputSchema: { type: "object", properties: { id: { type: "string" }, status: { type: "string", enum: ["open", "closed", "resolved"] } }, required: ["id", "status"] } },
  { name: "phd_add_memory", description: "Add a durable note to a project's cloud memory (non-obvious facts to remember). (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, content: { type: "string" }, author: { type: "string" } }, required: ["projectId", "content"] } },
  { name: "phd_add_roadmap", description: "Add a roadmap / upcoming-feature item to a project. status = planned|in_progress|done. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, title: { type: "string" }, detail: { type: "string" }, status: { type: "string", enum: ["planned", "in_progress", "done"] } }, required: ["projectId", "title"] } },
  { name: "phd_update_project", description: "Update a project's metadata: description, githubUrl, gitlabUrl, homepage, setupGuide, and its **aiPhilosophy** (how the AI should work here), **uiPhilosophy** (look & feel), **brandColor** (hex). (write)", inputSchema: { type: "object", properties: { id: { type: "string" }, description: { type: "string" }, githubUrl: { type: "string" }, gitlabUrl: { type: "string" }, homepage: { type: "string" }, setupGuide: { type: "string" }, aiPhilosophy: { type: "string" }, uiPhilosophy: { type: "string" }, brandColor: { type: "string" } }, required: ["id"] } },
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
  { name: "phd_git_merge_pr", description: "Merge a pull/merge request by number. method = squash (default) | merge | rebase. Needs a token in the env. (write)", inputSchema: { type: "object", properties: { projectId: { type: "string" }, number: { type: "number" }, method: { type: "string", enum: ["squash", "merge", "rebase"] } }, required: ["projectId", "number"] } },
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
    case "phd_list_projects": return api("GET", "/api/projects");
    case "phd_list_flows": return api("GET", "/api/flows" + (args.projectId ? `?projectId=${encodeURIComponent(args.projectId)}` : ""));
    case "phd_get_flow": return api("GET", `/api/flows/${encodeURIComponent(args.id)}`);
    case "phd_list_boards": return api("GET", "/api/boards" + (args.projectId ? `?projectId=${encodeURIComponent(args.projectId)}` : ""));
    case "phd_get_board": return api("GET", `/api/boards/${encodeURIComponent(args.id)}`);
    case "phd_card_history": return api("GET", `/api/cards/${encodeURIComponent(args.id)}/history`);
    case "phd_create_flow": return api("POST", "/api/flows", { title: args.title, kind: args.kind || "mindmap", scene: args.scene, projectId: args.projectId });
    case "phd_update_flow": return api("PUT", `/api/flows/${encodeURIComponent(args.id)}`, { scene: args.scene });
    case "phd_create_board": return api("POST", "/api/boards", { title: args.title, projectId: args.projectId });
    case "phd_add_card": return api("POST", "/api/cards", { columnId: args.columnId, title: args.title, body: args.body, tags: args.tags });
    case "phd_move_card": return api("PATCH", `/api/cards/${encodeURIComponent(args.id)}`, { toColumnId: args.toColumnId, toPosition: args.toPosition ?? 0, note: args.note });
    case "phd_get_project": return api("GET", `/api/projects/${encodeURIComponent(args.id)}`);
    case "phd_project_context": return api("GET", `/api/projects/${encodeURIComponent(args.id)}/context`);
    case "phd_list_items": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/items` + (args.kind ? `?kind=${args.kind}` : ""));
    case "phd_list_memory": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/memory`);
    case "phd_resolve_ref": return api("GET", `/api/ref/${encodeURIComponent(String(args.ref).replace(/^#/, ""))}`);
    case "phd_list_log": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/log`);
    case "phd_list_sop": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/sop`);
    case "phd_log": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/log`, { action: args.action, actor: args.actor || "ai", sessionId: args.sessionId || process.env.CLAUDE_SESSION_ID || process.env.PHD_SESSION_ID || null });
    case "phd_add_sop": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/sop`, { text: args.text, dirRef: args.dirRef, skillRef: args.skillRef });
    case "phd_list_assets": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/assets` + (args.folder ? `?folder=${encodeURIComponent(args.folder)}` : ""));
    case "phd_list_folders": return api("GET", `/api/projects/${encodeURIComponent(args.projectId)}/folders`);
    case "phd_update_project": return api("PATCH", `/api/projects/${encodeURIComponent(args.id)}`, { description: args.description, githubUrl: args.githubUrl, gitlabUrl: args.gitlabUrl, homepage: args.homepage, setupGuide: args.setupGuide, aiPhilosophy: args.aiPhilosophy, uiPhilosophy: args.uiPhilosophy, brandColor: args.brandColor });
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
    case "phd_add_memory": return api("POST", `/api/projects/${encodeURIComponent(args.projectId)}/memory`, { content: args.content, author: args.author });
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
