#!/usr/bin/env node
/**
 * Seed the dashboard with dummy data across EVERY feature, so the UI is testable.
 *
 * Usage:  node scripts/seed.mjs [baseUrl]
 *         PHD_URL=http://127.0.0.1:4319 node scripts/seed.mjs
 *
 * The dashboard must be running. Writes go over the REST API using the
 * same-origin trust path (the local-first posture) — `human` calls look like the
 * browser (addedBy/by = "you"); `ai` calls add an Authorization header so the
 * server attributes them to Claude (by = "ai"). Re-runnable: the project name
 * gets a unique suffix each run.
 */
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const BASE = process.argv[2] || process.env.PHD_URL || "http://127.0.0.1:4319";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), ".."); // the dashboard dir, for indexing
const SESSION = "seed-" + Math.random().toString(36).slice(2, 8);
const H_HUMAN = { "content-type": "application/json", "sec-fetch-site": "same-origin" };
const H_AI = { ...H_HUMAN, authorization: "Bearer seed-session" };
// a 1x1 PNG, reused to demo inline images in rich text (card descriptions + an issue)
const PX_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

let ok = 0, fail = 0;
async function req(method, path, body, who = "ai", raw = false) {
  const headers = who === "ai" ? { ...H_AI } : { ...H_HUMAN };
  const init = { method, headers };
  if (body !== undefined) init.body = raw ? body : JSON.stringify(body);
  if (raw) headers["content-type"] = raw;
  try {
    const res = await fetch(BASE + path, init);
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) { fail++; console.log(`  ✗ ${method} ${path} → ${res.status} ${data.error || text.slice(0, 80)}`); return null; }
    ok++; return data;
  } catch (e) { fail++; console.log(`  ✗ ${method} ${path} → ${e.message}`); return null; }
}
const get = (p) => req("GET", p);
const step = (m) => console.log(m);

async function main() {
  step(`\nSeeding ${BASE}  (session ${SESSION})\n`);
  const health = await get("/api/health");
  if (!health) { console.log("Dashboard not reachable — start it first (npm run dev / start)."); process.exit(1); }

  // ── 1. Project (+ philosophy, brand, palette) ─────────────────────────────
  step("• Project + philosophy + palette");
  let project = await req("POST", "/api/projects", { name: "Demo — Checkout Service", rootPath: ROOT }, "human");
  if (!project) { // name is unique; suffix on collision
    project = await req("POST", "/api/projects", { name: "Demo — Checkout " + SESSION, rootPath: ROOT }, "human");
  }
  if (!project) { console.log("Could not create the demo project — aborting."); process.exit(1); }
  const pid = project.id;
  console.log(`  project ${project.ref || ""} id=${pid}`);
  await req("PATCH", `/api/projects/${pid}`, {
    description: "A demo checkout microservice used to exercise every dashboard feature.",
    githubUrl: "https://github.com/acme/checkout", homepage: "https://acme.example",
    setupGuide: "1. `npm install`  2. `cp .env.example .env`  3. `npm run dev`",
    aiPhilosophy: "Guard money paths with contracts. Prefer boring, observable code. Never mutate an order in place — append events.",
    uiPhilosophy: "Calm, borderless, keyboard-first. Indigo accent, generous whitespace, motion that explains state — never decoration.",
    brandColor: "#4f46e5",
  }, "human");
  await req("POST", `/api/projects/${pid}/palette`, { palette: [
    { name: "Accent", color: "#4f46e5" }, { name: "Success", color: "#16a34a" },
    { name: "Warning", color: "#d97706" }, { name: "Danger", color: "#dc2626" },
  ] }, "human");

  // ── 2. Index the codebase (best-effort — powers Overview/Dir/Stack) ────────
  step("• Indexing the codebase (best-effort)");
  await req("POST", `/api/projects/${pid}/index`, {});

  // ── 3. SOP (read-before-touching-code) ────────────────────────────────────
  step("• SOP steps");
  await req("POST", `/api/projects/${pid}/sop`, { text: "**Load context first.** Read this project's memory + the last session's log before editing.\n\n- run `phd_project_context`\n- honour any `>>> RULE` markers", dirRef: "src/lib", skillRef: "the-phd-engineer" }, "human");
  await req("POST", `/api/projects/${pid}/sop`, { text: "Money paths (orders, payments) require a **regression test before merge**. Never skip:\n\n```\nnpm run test -- payments\n```", dirRef: "src/lib/payments" }, "human");
  await req("POST", `/api/projects/${pid}/sop`, { text: "Never edit the feature↔dir map by hand — [re-run the indexer](https://acme.example/docs/indexer) instead.", dirRef: "src/lib/indexer.ts" }, "human");

  // ── 4. Memory (markdown, non-derivable) ───────────────────────────────────
  step("• Memory notes");
  await req("POST", `/api/projects/${pid}/memory`, { content: "**Idempotency:** every `POST /charge` must carry an `Idempotency-Key`; the gateway dedupes for 24h. Do not remove.", author: "ai" });
  await req("POST", `/api/projects/${pid}/memory`, { content: "The **UAT** board lane is the one place a human writes to the board (feedback / rework). Do not revert it to read-only.", author: "ai" });

  // ── 5. Working log (session-stamped, mixed actors) ────────────────────────
  step("• Working log (session-stamped)");
  for (const [actor, action] of [
    ["ai", "Scaffolded the checkout service and wired the payment gateway stub."],
    ["ai", "Added idempotency keys to `POST /charge` — see memory note."],
    ["you", "Reviewed the guest-checkout flow; left UAT feedback on totals."],
    ["ai", "Picked up the rework: fixing zero-item cart totals."],
  ]) await req("POST", `/api/projects/${pid}/log`, { action, actor, sessionId: SESSION });

  // ── 6. Tasks + issues (rich text, dirRef → #refs) ─────────────────────────
  step("• Tasks + issues");
  await req("POST", `/api/projects/${pid}/items`, { kind: "task", title: "Add Apple Pay to the checkout sheet", body: "<p>Wire the <strong>Apple Pay</strong> button into the payment sheet and handle the merchant session.</p>", dirRef: "src/lib/payments", sessionId: SESSION });
  await req("POST", `/api/projects/${pid}/items`, { kind: "task", title: "Rate-limit the coupon endpoint", body: "<p>Coupon brute-forcing is possible — add a token bucket.</p>", dirRef: "src/app/api", sessionId: SESSION });
  await req("POST", `/api/projects/${pid}/items`, { kind: "issue", title: "Totals wrong for zero-item carts", body: "<p>An empty cart shows a negative total. Repro: remove all items, observe the summary.</p>", dirRef: "src/lib/cart", sessionId: SESSION });
  await req("POST", `/api/projects/${pid}/items`, { kind: "issue", title: "Webhook retries duplicate orders", body: "<p>Gateway retries create a second order when our 200 is slow.</p>", dirRef: "src/lib/payments", sessionId: SESSION });

  // ── 7. Roadmap (varied status) ────────────────────────────────────────────
  step("• Roadmap");
  await req("POST", `/api/projects/${pid}/roadmap`, { title: "Split payments (multi-tender)", detail: "Allow gift card + card in one order.", status: "planned" });
  await req("POST", `/api/projects/${pid}/roadmap`, { title: "Event-sourced orders", detail: "Append-only order events; project read models.", status: "in_progress" });
  await req("POST", `/api/projects/${pid}/roadmap`, { title: "PCI scope reduction", detail: "Tokenise at the edge; stop touching PANs.", status: "done" });

  // ── 8. Cheatsheets (versioned) ────────────────────────────────────────────
  step("• Cheatsheets");
  await req("POST", `/api/projects/${pid}/cheatsheets`, { library: "stripe", version: "16.2.0", content: "## Stripe 16.2\n- `stripe.paymentIntents.create({ amount, currency, idempotencyKey })`\n- Verify webhooks: `stripe.webhooks.constructEvent(body, sig, secret)`" });

  // ── 9. Creative structure map (zones) ─────────────────────────────────────
  step("• Structure map");
  await req("POST", `/api/projects/${pid}/structure`, {
    summary: "Three zones: an HTTP edge, a domain core (cart/orders/payments), and shared infra.",
    groups: [
      { name: "HTTP edge", color: "#4f46e5", summary: "Route handlers + validation.", nodes: [{ path: "src/app/api", label: "API routes", purpose: "REST surface" }] },
      { name: "Domain core", color: "#16a34a", summary: "The money paths.", nodes: [{ path: "src/lib/cart", label: "Cart", purpose: "line items + totals" }, { path: "src/lib/payments", label: "Payments", purpose: "gateway + idempotency" }] },
      { name: "Infra", color: "#d97706", summary: "Cross-cutting.", nodes: [{ path: "src/lib/store", label: "Store", purpose: "persistence seam" }] },
    ],
  });

  // ── 10. Docs (dev + user) ─────────────────────────────────────────────────
  step("• Documentation");
  await req("POST", `/api/projects/${pid}/docs`, { kind: "dev", title: "Payment gateway integration", content: "# Gateway\nWe use Stripe PaymentIntents. All charges are idempotent (see memory).\n\n## Webhooks\nVerify the signature; ignore duplicates by event id." });
  await req("POST", `/api/projects/${pid}/docs`, { kind: "user", title: "How to check out", content: "# Checking out\n1. Review your cart.\n2. Choose a payment method.\n3. Confirm — you'll get a receipt by email." });

  // ── 11. Mind-map / flow ───────────────────────────────────────────────────
  step("• Mind-map (architecture flow)");
  await req("POST", "/api/flows", { title: "Checkout — request flow", kind: "architecture", projectId: pid, scene: { els: [
    { id: "a", kind: "rect", x: 0, y: 0, w: 200, h: 90, text: "API route", path: "src/app/api", tag: "edge" },
    { id: "b", kind: "rect", x: 0, y: 210, w: 200, h: 90, text: "Cart", path: "src/lib/cart", tag: "domain" },
    { id: "c", kind: "rect", x: 260, y: 210, w: 200, h: 90, text: "Payments", path: "src/lib/payments", tag: "domain" },
    { id: "d", kind: "cylinder", x: 130, y: 420, w: 200, h: 100, text: "orders db", tag: "infra" },
    { id: "e1", kind: "arrow", from: "a", to: "b", anim: true },
    { id: "e2", kind: "arrow", from: "b", to: "c" },
    { id: "e3", kind: "arrow", from: "c", to: "d", anim: true },
  ] } });

  // ── 12. Board lifecycle (cards, moves+notes, UAT feedback + rework) ────────
  step("• Board — cards, moves, UAT feedback + rework");
  const boards = await get(`/api/boards?projectId=${pid}`);
  const board = boards && boards[0] ? await get(`/api/boards/${boards[0].id}`) : null;
  if (board) {
    const col = (t) => board.columns.find((c) => c.title === t)?.id;
    const todo = col("To do"), work = col("Working on it"), test = col("Testing"), uat = col("UAT");
    const mk = (columnId, title, tags, body) => req("POST", "/api/cards", { columnId, title, tags, body });
    const shot = await req("POST", `/api/uploads?name=${encodeURIComponent("guest-flow.png")}`, PX_PNG, "ai", "image/png");
    await mk(todo, "Add Apple Pay", ["payments"], "<p>Wire the <strong>Apple Pay</strong> button into the payment sheet and handle the <code>onvalidatemerchant</code> callback + merchant session.</p>");
    await mk(todo, "Rate-limit coupons", ["security"], "<p>Add a token-bucket limiter to <code>POST /coupon</code> — 10/min per IP — to stop brute-forcing.</p>");
    const guest = await mk(todo, "Guest checkout", ["checkout"],
      `<p>Allow checkout <strong>without an account</strong>. Proposed flow:</p>${shot?.url ? `<img src="${shot.url}" alt="guest flow">` : ""}<ul><li>email capture</li><li>shipping address</li><li>pay &amp; create a lightweight order</li></ul>`);
    await mk(work, "Event-sourced orders", ["orders"], "<p>Append-only order events; project read models for the receipt &amp; admin views. See the <em>Event-sourced orders</em> roadmap item.</p>");
    if (guest) {
      // advance the guest card through the lanes, recording WHY at each shift
      await req("PATCH", `/api/cards/${guest.id}`, { toColumnId: work, note: "Picked up — building the guest flow" });
      await req("PATCH", `/api/cards/${guest.id}`, { toColumnId: test, note: "Feature done; unit tests green" });
      await req("PATCH", `/api/cards/${guest.id}`, { toColumnId: uat, note: "Deployed to staging for review" });
      // a human reviews in UAT: feedback, then a rework request
      await req("POST", `/api/cards/${guest.id}/feedback`, { note: "<p>Totals are wrong for <strong>zero-item</strong> carts.</p>" }, "human");
      await req("POST", `/api/cards/${guest.id}/feedback`, { note: "<p>Please fix the zero-item total, then re-submit for UAT.</p>", rework: true, toColumnId: work }, "human");
    }
  } else console.log("  (no board found — skipped)");

  // ── 13. Drive (folders, markdown, uploads) ────────────────────────────────
  step("• Drive — folders, markdown, uploads");
  const designs = await req("POST", "/api/drive/folder", { name: "Designs", color: "#4f46e5" }, "human");
  await req("POST", "/api/drive/folder", { name: "Specs" }, "ai");
  await req("POST", "/api/drive/doc", { parentId: designs?.id ?? null, name: "checkout-spec.md", content: "# Checkout spec\n\n- Guest checkout\n- Apple Pay\n- Idempotent charges\n" }, "ai");
  await req("POST", "/api/drive/doc", { name: "README.md", content: "# Workspace\nDrop design files, specs, and notes here." }, "human");
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="12" fill="#4f46e5"/><text x="32" y="40" font-size="28" fill="#fff" text-anchor="middle">₹</text></svg>';
  await req("POST", `/api/drive/upload?parent=${designs?.id ?? ""}&name=${encodeURIComponent("brand-mark.svg")}`, svg, "human", "image/svg+xml");
  await req("POST", `/api/drive/upload?name=${encodeURIComponent("notes.txt")}`, "Some plain-text notes for the demo.", "ai", "text/plain");

  // ── 14. Project assets (folder, logo, icon) ───────────────────────────────
  step("• Assets — custom folder, logo (SVG), icon config");
  await req("POST", `/api/projects/${pid}/folders`, { path: "screenshots" }, "human");
  const logo = await req("POST", `/api/projects/${pid}/assets?folder=icons&name=${encodeURIComponent("logo.svg")}`, svg, "human", "image/svg+xml");
  if (logo?.id) {
    await req("PATCH", `/api/projects/${pid}`, { logoAssetId: logo.id }, "human");
    await req("POST", `/api/projects/${pid}/icons`, { scope: "module", key: "checkout", assetId: logo.id }, "ai");
  }

  // ── 15. Abbreviations (the $-menu) ────────────────────────────────────────
  step("• Abbreviations");
  for (const [key, value] of [["chk", "checkout service"], ["idem", "idempotency key"], ["gw", "payment gateway"]])
    await req("POST", "/api/abbreviations", { key, value }, "human");

  // ── 16. Rich text with an embedded (pasted-style) image ───────────────────
  step("• Rich text with an embedded image");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const up = await req("POST", `/api/uploads?name=${encodeURIComponent("screenshot.png")}`, png, "human", "image/png");
  if (up?.url) {
    await req("POST", `/api/projects/${pid}/items`, {
      kind: "issue", title: "Layout breaks on the receipt (see screenshot)",
      body: `<p>The totals row overlaps the footer. Screenshot:</p><img src="${up.url}" alt="receipt bug"><p>Repro on Safari 17.</p>`,
      dirRef: "src/app", sessionId: SESSION,
    }, "human");
  }

  // ── Verify: the one-call context bundle sees it all ───────────────────────
  step("\n• Verifying phd_project_context bundle…");
  const ctx = await get(`/api/projects/${pid}/context`);
  if (ctx) {
    const s = ctx.summary || {};
    console.log(`  project:        ${ctx.project?.name}`);
    console.log(`  sop steps:      ${ctx.sop?.length}`);
    console.log(`  recentLog:      ${ctx.recentLog?.length} (last by session ${ctx.recentLog?.[0]?.sessionId})`);
    console.log(`  memory:         ${ctx.memory?.length}`);
    console.log(`  open tasks:     ${s.openTasks}   open issues: ${s.openIssues}`);
    console.log(`  roadmap:        ${ctx.roadmap?.length}`);
    console.log(`  boards:         ${ctx.boards?.length} (cards: ${s.cards})`);
    console.log(`  humanFeedback:  ${ctx.humanFeedback?.length} awaiting  ← the UAT channel`);
    console.log(`  activity:       ${ctx.activity?.length}`);
  }

  step(`\nDone.  ✓ ${ok} writes, ✗ ${fail} failed.  Open ${BASE} and explore.\n`);
}
main();
