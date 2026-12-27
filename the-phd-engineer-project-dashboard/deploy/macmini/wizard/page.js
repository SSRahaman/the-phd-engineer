// deploy/macmini/wizard/page.js — the setup wizard page's behaviour: one step at a time, the disks and
// the settings of a previous install filled in from `setup.sh facts`, the summary and command from the
// server (flags.mjs), and the run's output read as it is written.
// >>> RULE: text from the Mac (disk names, messages, setup.sh's output) is put in with textContent,
// never as HTML: a disk can be named anything.
// >>> RULE: every call carries the one-time key from this page's address in a header; the server
// refuses anything without it (server.mjs allowed()).
(() => {
  "use strict";
  const KEY = new URLSearchParams(location.search).get("t") || "";
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));
  const form = $("#wizard");
  const STEPS = ["start", "signin", "database", "places", "files", "reach", "remote", "summary"];
  const NAMES = { start: "New or a backup", signin: "Sign-in", database: "Database", places: "Where data lives", files: "File storage", reach: "How to reach it", remote: "Remote control", summary: "Review and install" };
  /** Which step holds each field, so an error on the summary can lead back to it. */
  const FIELD_STEP = {
    restore_from: "start", restore_credentials: "start", restore_passphrase: "start", replace_data: "start",
    google_client_id: "signin", google_client_secret: "signin", github_client_id: "signin", github_client_secret: "signin", allowed_emails: "signin",
    db: "database", db_disk: "places", files_disk: "files", gcs_bucket: "files", gcs_credentials: "files", backups_disk: "places",
    objects: "files", s3_bucket: "files", s3_region: "files", s3_endpoint: "files", s3_access_key_id: "files", s3_secret_access_key: "files",
    proxy: "reach", domain: "reach", acme_email: "reach", tunnel_token: "reach",
    remote_login: "remote", authorized_key: "remote", screen_sharing: "remote", port: "summary", secrets: "summary",
  };
  let facts = null;
  let current = "start";

  async function api(path, body) {
    const init = { method: body === undefined ? "GET" : "POST", headers: { "x-phd-wizard-key": KEY } };
    if (body !== undefined) { init.headers["content-type"] = "application/json"; init.body = JSON.stringify(body); }
    const res = await fetch(path, init);
    if (res.status === 403) throw new Error("closed");
    return { status: res.status, data: await res.json().catch(() => ({})) };
  }
  function closed() { form.hidden = true; $("#closed").hidden = false; }
  function fail(err) { if (String(err && err.message) === "closed" || err instanceof TypeError) closed(); }

  // ── steps ──────────────────────────────────────────────────────────────────────────────────────────
  function show(step) {
    if (!STEPS.includes(step)) step = "start";
    current = step;
    for (const s of STEPS) $(`#${s}`).hidden = s !== step;
    for (const a of $$("[data-goto]")) { if (a.dataset.goto === step) a.setAttribute("aria-current", "step"); else a.removeAttribute("aria-current"); }
    // Keep the current step visible when the navigation moves into a horizontal strip.
    const nav = $(".steps");
    if (nav.scrollWidth > nav.clientWidth) {
      const active = nav.querySelector('[aria-current="step"]');
      nav.scrollLeft += active.getBoundingClientRect().left - nav.getBoundingClientRect().left
        + (active.offsetWidth - nav.clientWidth) / 2;
    }
    const i = STEPS.indexOf(step);
    $("#back").hidden = i === 0;
    $("#next").hidden = i === STEPS.length - 1;
    if (i < STEPS.length - 1) $("#next").textContent = `Next: ${NAMES[STEPS[i + 1]]}`;
    if (step === "summary") refreshPlan();
    const h = $(`#${step} h2`); if (h) { h.tabIndex = -1; h.focus({ preventScroll: false }); }
  }
  $("#back").addEventListener("click", () => show(STEPS[STEPS.indexOf(current) - 1]));
  $("#next").addEventListener("click", () => show(STEPS[STEPS.indexOf(current) + 1]));
  for (const a of $$("[data-goto]")) a.addEventListener("click", (e) => { e.preventDefault(); show(a.dataset.goto); history.replaceState(null, "", `${location.search}#${a.dataset.goto}`); });

  // ── fields that open other fields ──────────────────────────────────────────────────────────────────
  function syncToggles() {
    for (const box of $$("input[data-toggle]")) $(`#${box.dataset.toggle}`).hidden = !box.checked;
    for (const group of ["remote_login", "screen_sharing"]) {
      for (const r of $$(`input[name="${group}"]`)) if (r.dataset.show) $(`#${r.dataset.show}`).hidden = !r.checked;
    }
    const backup = value("start_with") === "backup";
    $("#backup-fields").hidden = !backup;
    $("#credentials-fields").hidden = !value("restore_credentials").trim();
    $("#replace-field").hidden = !(facts && facts.previous.DB);
    $("#signin-new").hidden = backup;
    $("#signin-backup").hidden = !backup;
    const proxy = value("proxy");
    for (const r of $$('input[name="proxy"]')) $(`#${r.dataset.panel}`).hidden = r.value !== proxy;
    const storage = value("objects");
    $("#ssd-fields").hidden = storage !== "ssd";
    $("#gcs-fields").hidden = storage !== "gcs";
    $("#s3-fields").hidden = !["s3", "utho"].includes(storage);
    $("#s3-custom").hidden = storage !== "s3";
    $("#utho-endpoint").hidden = storage !== "utho";
    $("#bucket-backup").hidden = !["s3", "utho", "gcs"].includes(storage);
    $("#domain").value = proxy === "tailscale" ? "" : ($(`#domain-${proxy}`)?.value || "").trim();
    const host = proxy === "tailscale" ? (facts && facts.tailscale) || "<this-mac>.<your-network>.ts.net" : $("#domain").value || "<your address>";
    for (const c of $$("code.redirect")) c.textContent = `https://${host}/api/auth/${c.dataset.provider}/callback`;
    for (const c of $$("code.ts-vnc")) c.textContent = `vnc://${(facts && facts.tailscale) || "<this-mac>.<your-network>.ts.net"}`;
  }
  const value = (name) => { const el = form.elements.namedItem(name); return el ? (el.value ?? "") : ""; };
  form.addEventListener("input", syncToggles);
  form.addEventListener("change", syncToggles);
  for (const d of $$("[data-domain]")) d.addEventListener("input", () => { for (const o of $$("[data-domain]")) if (o !== d) o.value = d.value; });

  // ── where the data lives: one group per kind, from the disks setup.sh listed ────────────────────────
  const KINDS = [["db_disk", "The database", "DB_DISK"], ["files_disk", "Uploaded and created files", "FILES_DISK"], ["backups_disk", "The nightly copies", "BACKUPS_DISK"]];
  function renderDisks() {
    const box = $("#disk-groups");
    const keep = {}; for (const [n] of KINDS) keep[n] = value(n);
    box.replaceChildren();
    $("#file-disks").replaceChildren();
    for (const [name, title, prevKey] of KINDS) {
      const fixed = facts.previous[prevKey];
      const fs = document.createElement("fieldset"); fs.className = "group"; fs.id = `group-${name}`;
      const lg = document.createElement("legend"); lg.className = "label"; lg.textContent = title;
      if (fixed) { const m = document.createElement("span"); m.className = "meta"; m.textContent = " · fixed since the first install"; lg.append(m); }
      fs.append(lg);
      const options = name === "files_disk" ? facts.disks : [{ path: "mac", label: "This Mac", problem: "" }, ...facts.disks];
      for (const d of options) {
        const lab = document.createElement("label"); lab.className = "choice";
        const r = document.createElement("input"); r.type = "radio"; r.name = name; r.value = d.path;
        const want = fixed || keep[name] || "mac";
        r.checked = want === d.path;
        if (d.problem || (fixed && fixed !== d.path)) { r.disabled = true; lab.classList.add("is-disabled"); }
        const span = document.createElement("span");
        const strong = document.createElement("strong"); strong.textContent = d.path === "mac" ? "This Mac" : d.label || d.name;
        span.append(strong);
        if (d.problem) { const p = document.createElement("span"); p.className = "error-text"; p.textContent = ` · ${d.problem}`; span.append(p); }
        lab.append(r, span); fs.append(lab);
      }
      if (fixed && fixed !== "mac" && !facts.disks.some((d) => d.path === fixed)) {
        const p = document.createElement("p"); p.className = "error-text"; p.textContent = `It is on ${fixed}, which is not connected. Connect it and look again.`; fs.append(p);
      }
      if (name === "files_disk") {
        if (!options.length && !fixed) {
          const hint = document.createElement("p"); hint.className = "hint";
          hint.textContent = "Connect the SSD to this Mac, then look for disks again."; fs.append(hint);
        }
        $("#file-disks").append(fs);
      } else box.append(fs);
    }
    $("#disk-note").textContent = facts.disks.length ? `${facts.disks.length} external disk(s) found.` : "No external disk is connected.";
    syncToggles();
  }

  function setRadio(name, v) { const r = form.querySelector(`input[name="${name}"][value="${CSS.escape(v)}"]`); if (r && !r.disabled) r.checked = true; }
  function setText(id, v) { const el = $(`#${id}`); if (el && v && !el.value) el.value = v; }
  function prefill() {
    const p = facts.previous;
    if (p.PROXY) setRadio("proxy", p.PROXY);
    if (p.DOMAIN && p.PROXY && p.PROXY !== "tailscale") { setText(`domain-${p.PROXY}`, p.DOMAIN); for (const o of $$("[data-domain]")) if (!o.value) o.value = p.DOMAIN; }
    if (p.OBJECTS) {
      let kind = p.OBJECTS;
      if (kind === "fs" && p.FILES_DISK && p.FILES_DISK !== "mac") kind = "ssd";
      if (kind === "s3" && p.S3_ENDPOINT === "https://innoida.utho.io" && !p.S3_REGION) kind = "utho";
      setRadio("objects", kind);
      for (const r of $$('input[name="objects"]')) {
        if (r.value !== kind) { r.disabled = true; r.closest("label").classList.add("is-disabled"); }
      }
      for (const id of ["gcs_bucket", "s3_bucket", "s3_endpoint"]) $("#" + id).readOnly = true;
    }
    setText("gcs_bucket", p.GCS_BUCKET);
    setText("s3_bucket", p.S3_BUCKET); setText("s3_region", p.S3_REGION); setText("s3_endpoint", p.S3_ENDPOINT);
    if (p.GOOGLE_CLIENT_ID) { form.elements.namedItem("google_on").checked = true; setText("google_client_id", p.GOOGLE_CLIENT_ID); }
    if (p.GITHUB_CLIENT_ID) { form.elements.namedItem("github_on").checked = true; setText("github_client_id", p.GITHUB_CLIENT_ID); }
    setText("allowed_emails", p.ALLOWED_EMAILS); setText("acme_email", p.ACME_EMAIL);
    if (p.PORT && p.PORT !== "4319") setText("port", p.PORT);
    if (p.DB) { setRadio("db", p.DB); for (const r of $$('input[name="db"]')) if (r.value !== p.DB) { r.disabled = true; r.closest("label").classList.add("is-disabled"); } }
    if (p.SECRETS) { setRadio("secrets", p.SECRETS); for (const r of $$('input[name="secrets"]')) if (r.value !== p.SECRETS) { r.disabled = true; r.closest("label").classList.add("is-disabled"); } }
    const now = (v) => (v === "on" ? "· on now" : v === "off" ? "· off now" : "");
    $("#rl-now").textContent = now(facts.remoteLogin);
    $("#ss-now").textContent = now(facts.screenSharing);
    $("#key-state").textContent = facts.sshKeys ? "This Mac already has a key in ~/.ssh/authorized_keys; add another here if you like." : "This Mac has no key yet: paste one, or Remote Login stays off.";
    $("#ts-status").textContent = facts.tailscale ? `Tailscale is signed in. This Mac's address will be https://${facts.tailscale}` : "Tailscale is not signed in on this Mac yet (or MagicDNS is off). Do the steps above; the install stops with the reason if something is missing.";
  }

  async function loadFacts(first) {
    try {
      const { data } = await api("/api/state");
      facts = data;
      renderDisks();
      if (first) prefill();
      syncToggles();
    } catch (err) {
      fail(err);
      const e = $("#load-error"); e.hidden = false; e.textContent = "Could not read this Mac's disks and settings. Close this tab and double-click Setup PhD Engineer again.";
    }
  }
  $("#refresh-files").addEventListener("click", () => loadFacts(false));
  $("#look-again").addEventListener("click", () => loadFacts(false));

  // ── the summary ────────────────────────────────────────────────────────────────────────────────────
  function formData() {
    syncToggles();
    const out = {};
    for (const el of form.elements) {
      if (!el.name || el.disabled) continue;
      if (el.type === "radio") { if (el.checked) out[el.name] = el.value; }
      else if (el.type === "checkbox") { if (el.checked) out[el.name] = "on"; }
      else out[el.name] = el.value;
    }
    if (out.start_with !== "backup") for (const k of Object.keys(out)) { if (k.startsWith("restore_") || k === "replace_data") delete out[k]; }
    if (out.objects !== "ssd") delete out.files_disk;
    if (out.objects !== "gcs") { delete out.gcs_credentials; delete out.gcs_bucket; }
    if (!["s3", "utho"].includes(out.objects)) {
      delete out.s3_access_key_id; delete out.s3_secret_access_key; delete out.s3_bucket;
    }
    return out;
  }
  function choicesList(f) {
    const label = (name) => { const r = form.querySelector(`input[name="${name}"]:checked`); if (!r) return ""; const l = r.closest("label"); return (l.querySelector("strong") || l.querySelector("span")).textContent.trim(); };
    const taken = (name) => f.start_with === "backup" && (f.restore_credentials || "").trim() && f[`restore_${name}`];
    const signin = [f.start_with === "backup" ? "as in the backup" : "Email and password", (f.google_on || taken("google")) && "Google", (f.github_on || taken("github")) && "GitHub"].filter(Boolean).join(", ");
    const files = {
      fs: "This Mac", ssd: "External SSD · " + (label("files_disk") || "choose a disk"),
      gcs: "Google Cloud Storage · " + (f.gcs_bucket || "choose a bucket"),
      utho: "Utho · Noida, India · " + (f.s3_bucket || "choose a bucket"),
      s3: "S3 · " + (f.s3_bucket || "choose a bucket"),
    };
    const file = (name) => (f[name] || "").trim().split("/").pop();
    const rows = [
      ["Starts with", f.start_with !== "backup" ? "no backup" : `${file("restore_from") || "choose a backup"}${file("restore_credentials") ? ` and ${file("restore_credentials")}` : ""}`],
      ["Sign-in", signin], ["Database", label("db")],
      ["Database lives on", label("db_disk")], ["Files", files[f.objects]],
      ["Nightly copies on", label("backups_disk")],
      ["Way in", f.proxy === "tailscale" ? `Tailscale${facts && facts.tailscale ? ` (https://${facts.tailscale})` : ""}` : `${label("proxy")}, https://${f.domain || "?"}`],
      ["Remote Login", { leave: "left as it is", on: "turn on, keys only", off: "turn off" }[f.remote_login] || ""],
      ["Screen Sharing", { leave: "later", on: "turn on (you click in System Settings)", off: "turn off (you click in System Settings)" }[f.screen_sharing] || ""],
    ];
    const dl = $("#choices"); dl.replaceChildren();
    for (const [k, v] of rows) { const dt = document.createElement("dt"); dt.textContent = k; const dd = document.createElement("dd"); dd.textContent = v; dl.append(dt, dd); }
  }
  function showErrors(errors) {
    for (const el of $$("[aria-invalid]")) el.removeAttribute("aria-invalid");
    const box = $("#plan-errors"); box.replaceChildren();
    box.hidden = !errors.length;
    if (!errors.length) return;
    const p = document.createElement("p"); p.className = "label"; p.textContent = "Fix these first:"; box.append(p);
    const ul = document.createElement("ul");
    for (const e of errors) {
      const li = document.createElement("li"); const a = document.createElement("a"); a.href = "#";
      const step = FIELD_STEP[e.field] || "start";
      a.textContent = `${NAMES[step]}: ${e.message}`;
      a.addEventListener("click", (ev) => { ev.preventDefault(); show(step); const el = document.getElementById(e.field) || form.querySelector(`[name="${e.field}"]`); if (el) el.focus(); });
      const el = document.getElementById(e.field); if (el) el.setAttribute("aria-invalid", "true");
      li.append(a); ul.append(li);
    }
    box.append(ul);
  }
  let lastPlanOk = false;
  async function refreshPlan() {
    const f = formData();
    choicesList(f);
    try {
      const { data } = await api("/api/plan", { form: f });
      $("#command").textContent = data.command || "";
      const typed = data.secretNames || [], stored = typed.filter((n) => n !== "PHD_RESTORE_PASSPHRASE");
      $("#secret-names").textContent = [
        stored.length && `Not in the command: ${stored.join(", ")}. Each is handed to setup.sh on its input when it asks for it, and goes straight into the store.`,
        stored.length < typed.length && "Not in the command: the passphrase. It is handed to setup.sh once, and it is not stored.",
        !typed.length && "No secret is typed on this page; the ones the app needs are made on this Mac.",
      ].filter(Boolean).join(" ");
      showErrors(data.errors || []);
      lastPlanOk = !(data.errors || []).length;
      $("#install").disabled = $("#preview").disabled = !lastPlanOk;
    } catch (err) { fail(err); }
  }
  $("#summary").addEventListener("change", refreshPlan);

  // ── the run ────────────────────────────────────────────────────────────────────────────────────────
  async function startRun(dryRun) {
    const out = $("#output"); out.hidden = false; out.textContent = "";
    const result = $("#result"); result.hidden = true; result.replaceChildren();
    $("#install").disabled = $("#preview").disabled = true; $("#close").disabled = true;
    try {
      const { status, data } = await api("/api/run", { form: formData(), dryRun });
      if (status !== 202) { showErrors(data.errors || [{ field: "", message: data.error || "The run did not start." }]); $("#install").disabled = $("#preview").disabled = false; $("#close").disabled = false; return; }
      let from = 0;
      for (;;) {
        const { data: o } = await api(`/api/output?from=${from}`);
        if (o.text) { out.textContent += o.text; out.scrollTop = out.scrollHeight; }
        from = o.next;
        if (o.done) { finished(o.code, dryRun); break; }
      }
    } catch (err) { fail(err); }
  }
  function finished(code, dryRun) {
    const r = $("#result"); r.hidden = false; r.className = `notice ${code === 0 ? "notice-ok" : "notice-warn"}`;
    const p = document.createElement("p");
    if (dryRun) p.textContent = code === 0 ? "The preview ran: above is what Install would do. Nothing was changed." : "The preview stopped; the reason is at the end of the output. Change the answer it names and preview again.";
    else if (code === 0) {
      const host = value("proxy") === "tailscale" ? (facts && facts.tailscale) || "your Tailscale address" : value("domain");
      p.textContent = value("start_with") === "backup"
        ? `Your backup is loaded. Open https://${host} and sign in. The list "What is left for you" above says how, and what to run on your other computers. This wizard closes in a few seconds.`
        : `Installed. Open https://${host}/setup, and type the one-time setup code. To see it, type in Terminal:  sudo /opt/phd/bin/phdctl setup-code   The list "What is left for you" above names the steps that are yours. This wizard closes in a few seconds.`;
    } else p.textContent = "The install stopped; the reason is at the end of the output (and in ~/Library/Logs/PhDEngineer). Fix it and press Install again: every step checks first, so a second run picks up where this one stopped.";
    r.append(p);
    $("#install").disabled = $("#preview").disabled = false; $("#close").disabled = false;
  }
  $("#preview").addEventListener("click", () => startRun(true));
  $("#install").addEventListener("click", () => startRun(false));
  $("#close").addEventListener("click", async () => { try { await api("/api/close", {}); } catch { /* closed */ } closed(); });

  show((location.hash || "#start").slice(1));
  loadFacts(true);
})();
