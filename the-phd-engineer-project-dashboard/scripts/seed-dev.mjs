#!/usr/bin/env node
/*
  Fill a RUNNING dev server with believable data, over its own HTTP API.

      PHD_DB_BACKEND=memory npx next dev -H 127.0.0.1 -p 4319      # in one terminal
      node scripts/seed-dev.mjs                                    # in another
      node scripts/seed-dev.mjs --url http://127.0.0.1:4401        # another port

  >>> WHY it goes through the API and not the store: the memory backend lives inside the server
  process (there is no file to write to), and going through the routes means the seed exercises
  exactly what the UI and Claude use — a card made here has a ref, a history row and a live event.

  >>> RESTRICTION: for a local dev server only. It sends `sec-fetch-site: same-origin`, which the
  open local posture trusts (lib/api.ts `guard`); a server that requires sign-in ignores that
  header and answers 401. To seed one of those, pass a token: PHD_TOKEN=… — everything is then
  recorded as done by Claude ("ai"), because that is what a token is.

  Safe to run twice: projects are matched by name and a project that already has cards is left
  as it is. Routes that do not exist yet (404) are skipped, not fatal.
*/

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
const BASE = (arg("url") || process.env.PHD_URL || "http://127.0.0.1:4319").replace(/\/+$/, "");
const TOKEN = process.env.PHD_TOKEN || "";

async function call(method, path, body) {
  const headers = TOKEN ? { authorization: `Bearer ${TOKEN}` } : { "sec-fetch-site": "same-origin" };
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}
async function must(method, path, body) {
  const r = await call(method, path, body);
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}
/** For routes another part of the app may not have built yet. */
async function may(method, path, body) {
  const r = await call(method, path, body).catch(() => ({ ok: false, status: 0, data: null }));
  if (!r.ok) console.log(`  skipped ${method} ${path} (${r.status || "no answer"})`);
  return r.ok ? r.data : null;
}

const p = (text) => `<p>${text}</p>`;

/*
  lane: "todo" (the first lane) · "working" · "testing" · "review" (the UAT lane) · "done" (the last).
  They are ROLES, resolved against the board's real lanes below — a board's lanes can be renamed.
  A card is CREATED in the backlog and then moved lane by lane, so its history reads like a real one.
*/
const PROJECTS = [
  {
    name: "Checkout service", framework: "nextjs", repoUrl: "https://github.com/example/checkout-service", brandColor: "#2f5bd3",
    cards: [
      { title: "Retry a declined card once before showing the error", kind: "task", priority: "high", tags: ["payments"], lane: "review", body: p("A soft decline (code 51 or 91) is retried once after 800 ms. A hard decline is shown immediately."), note: p("Retry added behind the <code>retrySoftDeclines</code> flag. Ready for review.") },
      { title: "Totals are off by one cent when a coupon and tax both apply", kind: "bug", priority: "high", tags: ["pricing", "tax"], lane: "review", body: p("Tax is rounded per line, the coupon on the total. Round once, at the end."), note: p("Rounding moved to the order total. Three failing cases added as tests.") },
      { title: "Show the saved address on the review step", kind: "task", tags: ["checkout"], lane: "testing" },
      { title: "Apple Pay sheet does not open on the second attempt", kind: "bug", priority: "medium", tags: ["payments", "ios"], lane: "working" },
      { title: "Webhook signature check accepts an empty secret", kind: "bug", priority: "high", tags: ["security"], lane: "todo" },
      { title: "Move the order summary into its own component", kind: "task", priority: "low", tags: ["refactor"], lane: "todo" },
      { title: "Write the runbook for a payment provider outage", lane: "todo" },
      { title: "Decide whether guest checkout keeps the cart for 30 days", lane: "todo", tags: ["product"] },
      { title: "Add idempotency keys to the create-order call", kind: "task", tags: ["payments"], lane: "done", note: p("Keys are derived from the cart id and its version.") },
      { title: "Currency symbol missing for JPY", kind: "bug", tags: ["i18n"], lane: "done" },
      { title: "Upgrade the payment SDK to v9", kind: "task", lane: "done" },
    ],
    feedback: [{ card: 1, note: p("The 3-item case still shows 19.98 instead of 19.99 on my phone. Screenshot attached in the thread.") }],
    log: [
      ["ai", "Added a single retry for soft declines and covered it with tests"],
      ["ai", "Moved rounding to the order total; fixed the one-cent difference with coupon and tax"],
      ["you", "Reviewed the coupon rounding on a phone: one case still wrong"],
      ["ai", "Upgraded the payment SDK to v9 and removed the deprecated tokenise call"],
    ],
    session: { title: "Fix the one-cent rounding difference when a coupon and tax both apply", branch: "fix/coupon-rounding", minutesAgo: 2 },
  },
  {
    name: "Field notes app", framework: "react-native", repoUrl: "https://github.com/example/field-notes", brandColor: "#1a7f37",
    cards: [
      { title: "Offline queue loses a note when the app is killed mid-sync", kind: "bug", priority: "high", tags: ["sync", "offline"], lane: "working" },
      { title: "Photo attachments: compress before upload", kind: "task", tags: ["media"], lane: "review", note: p("Images are resized to 2048 px on the long edge before upload.") },
      { title: "Dark theme for the note editor", kind: "task", priority: "low", tags: ["ui"], lane: "todo" },
      { title: "Search should match text inside checklists", kind: "task", tags: ["search"], lane: "todo" },
      { title: "Crash when the location permission is denied twice", kind: "bug", priority: "medium", tags: ["android"], lane: "todo" },
      { title: "Onboarding: three screens instead of five", lane: "done" },
    ],
    feedback: [],
    log: [
      ["ai", "Resized photos to 2048 px before upload; a 12 MB photo is now about 600 KB"],
      ["ai", "Reproduced the lost note: the queue is written after the request starts, not before"],
    ],
    session: { title: "Why does the offline queue lose a note when the app is killed?", branch: "fix/offline-queue", minutesAgo: 47 },
  },
  {
    name: "ERP bench", framework: "frappe", repoUrl: "", brandColor: "#8a5a00",
    apps: ["erpnext", "hrms", "warehouse_ext"],
    cards: [
      { title: "Stock ledger report times out for a year of data", kind: "bug", priority: "high", tags: ["reports"], app: "erpnext", lane: "working" },
      { title: "Add a pick-list print format with bin locations", kind: "task", tags: ["print"], app: "warehouse_ext", lane: "review", note: p("Print format added. Bins are sorted by aisle, then shelf.") },
      { title: "Leave approval email goes to the wrong manager", kind: "bug", priority: "medium", tags: ["email"], app: "hrms", lane: "todo" },
      { title: "Barcode scan should focus the quantity field", kind: "task", app: "warehouse_ext", lane: "todo" },
      { title: "Plan the upgrade to the next major version", lane: "todo", tags: ["upgrade"] },
      { title: "Scheduler stops after a failed backup", kind: "bug", lane: "done" },
    ],
    feedback: [],
    log: [
      ["ai", "Added the pick-list print format in warehouse_ext"],
      ["ai", "Profiled the stock ledger report: 92% of the time is one unindexed join"],
    ],
    session: { title: "Stock ledger report times out for a year of data", branch: "develop", minutesAgo: 190, ended: true },
  },
  {
    name: "Docs site", framework: "vanilla", repoUrl: "https://gitlab.com/example/docs-site", brandColor: "",
    cards: [
      { title: "Broken anchor links on the API reference page", kind: "bug", tags: ["links"], lane: "todo" },
      { title: "Add a search box", kind: "task", lane: "todo" },
    ],
    feedback: [],
    log: [],
    session: null,
  },
];

/** Things created only to be deleted — so the Bin has something in it. */
const BINNED = ["Try a carousel on the product page", "Duplicate of the coupon rounding bug"];

async function seedProject(spec, device) {
  let project;
  const made = await call("POST", "/api/projects", { name: spec.name, framework: spec.framework, repoUrl: spec.repoUrl || undefined });
  if (made.ok) project = made.data;
  else if (made.status === 409) project = (await must("GET", "/api/projects")).find((x) => x.name === spec.name);
  else throw new Error(`POST /api/projects → ${made.status} ${JSON.stringify(made.data)}`);
  if (!project) throw new Error(`could not create or find ${spec.name}`);
  console.log(`${spec.name}  #${project.ref}`);

  if (spec.brandColor) await may("PATCH", `/api/projects/${project.id}`, { brandColor: spec.brandColor });
  if (spec.apps) {
    await may("PUT", `/api/projects/${project.id}/facets/frappe`, {
      deviceId: device?.id, deviceName: device?.name ?? "Work laptop",
      data: { bench: "/home/dev/frappe-bench", apps: spec.apps.map((name) => ({ name, version: "15.0.0", branch: "develop" })), sites: [{ name: "dev.localhost", apps: spec.apps }] },
    });
  }

  const boards = await must("GET", `/api/boards?projectId=${project.id}`);
  const list = Array.isArray(boards) ? boards : boards.boards ?? [];
  if (!list[0]) { console.log("  no board — skipped its cards"); return project; }
  const board = await must("GET", `/api/boards/${list[0].id}`);
  if (board.cards.length > 0) { console.log("  already has cards — left as it is"); return project; }
  const lanes = board.columns;
  const last = lanes.length - 1;
  const uat = lanes.findIndex((l) => l.kind === "uat");
  const at = { todo: 0, working: Math.min(1, last), testing: Math.min(2, last), review: uat >= 0 ? uat : Math.max(0, last - 1), done: last };

  const ids = [];
  for (const c of spec.cards) {
    const card = await must("POST", "/api/cards", { columnId: lanes[0].id, title: c.title, body: c.body, kind: c.kind ?? null, tags: c.tags ?? [], priority: c.priority, app: c.app });
    ids.push(card.id);
    // Walk it to its lane one lane at a time; the remark goes on the last step.
    const target = at[c.lane] ?? 0;
    for (let step = 1; step <= target; step++) {
      await must("PATCH", `/api/cards/${card.id}`, { toColumnId: lanes[step].id, toPosition: 0, note: step === target ? c.note : undefined });
    }
  }
  for (const f of spec.feedback) await may("POST", `/api/cards/${ids[f.card]}/feedback`, { note: f.note });
  for (const [actor, action] of spec.log) await may("POST", `/api/projects/${project.id}/log`, { actor, action });

  if (spec.session && device) {
    const s = spec.session;
    const id = `seed-${project.id}`.slice(0, 60);
    const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
    const lines = [
      { type: "user", uuid: `${id}-1`, sessionId: id, cwd: `/home/dev/${project.slug ?? "project"}`, gitBranch: s.branch, timestamp: ago(s.minutesAgo + 14), message: { role: "user", content: s.title } },
      { type: "assistant", uuid: `${id}-2`, sessionId: id, timestamp: ago(s.minutesAgo), message: { role: "assistant", model: "claude-sonnet-4-5", content: [{ type: "text", text: "I looked at where this happens and have a fix ready to review." }] } },
    ];
    await may("POST", "/api/claude/sync", {
      deviceId: device.id, sessionId: id, cwd: lines[0].cwd, projectId: project.id, gitBranch: s.branch,
      offset: 0, chunk: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", event: s.ended ? "end" : undefined,
    });
  }
  return project;
}

async function main() {
  const health = await call("GET", "/api/health").catch(() => null);
  if (!health) { console.error(`No server at ${BASE}. Start one first (see the top of this file).`); process.exit(1); }

  const device = await may("POST", "/api/devices", { id: "seed-work-laptop", name: "Work laptop", hostname: "work-laptop", platform: "linux", agentVersion: "0.0.0-seed" });

  const projects = [];
  for (const spec of PROJECTS) projects.push(await seedProject(spec, device));

  const trash = await may("GET", "/api/trash");
  if (Array.isArray(trash) && trash.length === 0 && projects[0]) {
    for (const title of BINNED) {
      const card = await may("POST", "/api/cards", { projectId: projects[0].id, title });
      if (card?.id) await may("DELETE", `/api/cards/${card.id}`);
    }
  }
  console.log(`Seeded ${BASE}`);
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
