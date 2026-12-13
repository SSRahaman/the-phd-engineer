import { getStore } from "@/lib/store";
import { startCommandJob, getCommandJob, redactArgs, type CommandStep } from "@/lib/commandJob";
import { getDbCreds } from "@/lib/dbCreds";
import { buildPlan, LATEST_STABLE } from "@/lib/frappeBootstrap";
import { benchRoot } from "@/lib/projectPaths";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/*
  Run a long, machine-changing job for a project — streamed, and gated.

  >>> RULE: the caller picks a `kind` + options; the SERVER turns those into the argv (below).
  No caller ever supplies a command string — that would be remote code execution. See commandJob.
  >>> RULE: anything that changes the machine needs `confirm: "RUN"` from a human. Without it the
  request is refused. `dryRun: true` needs no confirmation because it executes nothing.
*/

const CONFIRM = "RUN";

/** Turn a `kind` + options into the exact steps to run. The ONLY place argv is built. */
function planFor(kind: string, opts: Record<string, unknown>, bench: string): CommandStep[] | null {
  const s = (v: unknown, fallback = "") => (typeof v === "string" && v.trim() ? v.trim() : fallback);
  if (kind === "frappe-bootstrap") {
    // Reuse the same plan the preview showed, so what you confirmed is what runs.
    const branch = s(opts.frappeBranch, LATEST_STABLE);
    const site = s(opts.siteName, "dev.localhost");
    const erpnext = opts.erpnext !== false;
    const apps = Array.isArray(opts.apps) ? (opts.apps as { url?: string; branch?: string }[]) : [];
    const steps: CommandStep[] = [
      { title: `Create the bench (Frappe ${branch})`, cmd: "bench", args: ["init", "--frappe-branch", branch, bench] },
    ];
    if (erpnext) steps.push({ title: "Add ERPNext", cmd: "bench", args: ["get-app", "--branch", branch, "erpnext"], cwd: bench });
    for (const a of apps) {
      const url = s(a?.url); if (!url) continue;
      const br = s(a?.branch);
      steps.push({ title: `Add ${url.split("/").pop()}`, cmd: "bench", args: br ? ["get-app", "--branch", br, url] : ["get-app", url], cwd: bench });
    }
    steps.push({ title: `Create the site ${site}`, cmd: "bench", args: ["new-site", site], cwd: bench });
    if (erpnext) steps.push({ title: `Install ERPNext on ${site}`, cmd: "bench", args: ["--site", site, "install-app", "erpnext"], cwd: bench });
    return steps;
  }
  if (kind === "frappe-update") {
    // >>> NATIVE update (the user's rework of card78 — "update app should be native support of
    // update apps", modelled on Frappe Cloud's select-apps-then-deploy). `bench update` pulls,
    // runs patches, builds assets and migrates — the whole safe flow, not a raw git pull. With a
    // selection it targets just those apps: `bench update --apps app1,app2`.
    const asked = Array.isArray(opts.apps) ? (opts.apps as unknown[]).map((a) => String(a)) : [];
    const apps = asked.filter((a) => /^[a-z][a-z0-9_]*$/i.test(a));
    /*
      >>> A REJECTED selection is not "no selection". If every name failed validation we used to
      fall through to the bench-wide form — so one unusable app name silently turned "update this
      one app" into "update everything", and with --reset ticked, into a hard reset of every app in
      the bench. Refusing is the only safe reading of an instruction we could not understand.
    */
    if (asked.length > 0 && apps.length === 0) return null;
    // >>> --reset does `git reset --hard` on the updated apps — the escape hatch when an app has
    // UNCOMMITTED local changes (bench update otherwise aborts: "You have local changes…"). It also
    // clears the shallow_clone unshallow warning. DESTRUCTIVE: it discards those local changes, so
    // it's only safe on a read-only Frappe app (build artifacts like yarn.lock), never on unsaved work.
    const reset = opts.reset === true;
    const args = ["update", ...(apps.length ? ["--apps", apps.join(",")] : []), ...(reset ? ["--reset"] : [])];
    const title = `${apps.length ? `Update ${apps.join(", ")}` : "Update Frappe and all apps"}${reset ? " — --reset (discards local changes)" : ""}`;
    return [{ title, cmd: "bench", args, cwd: bench }];
  }
  if (kind === "bench-self-update") {
    // Update the bench CLI itself (this bench is installed via `uv tool`, per the shebang under
    // ~/.local/share/uv/tools/frappe-bench). Not the apps — the `bench`/frappe-bench python package.
    return [{ title: "Update the bench CLI (uv tool upgrade frappe-bench)", cmd: "uv", args: ["tool", "upgrade", "frappe-bench"], cwd: bench }];
  }
  if (kind === "frappe-backup") {
    // Offsite backup: --backup-path writes the archive wherever the user chose.
    const site = s(opts.siteName, "dev.localhost");
    const dest = s(opts.destDir);
    const args = ["--site", site, "backup", "--with-files"];
    if (dest) args.push("--backup-path", dest);
    return [{ title: `Back up ${site}${dest ? ` to ${dest}` : ""}`, cmd: "bench", args, cwd: bench }];
  }
  if (kind === "frappe-restore") {
    /* >>> RESTRICTION: restore OVERWRITES the site's database. It is gated like everything else,
       but it is also the one job where a mistake is unrecoverable, so the file must be named
       explicitly — we never guess a "latest" backup.
       >>> Run it NON-INTERACTIVELY: a spawned `bench restore` has no TTY, so without these it
       hangs forever on bench's prompts (DB super-user, root password, and the cross-version
       "continue anyway?"). `--force` skips the version confirmation; the DB root creds skip the
       login prompts. The password is a SECRET — masked in every display via secretArgs. */
    const site = s(opts.siteName); const file = s(opts.file);
    if (!site || !file) return null;
    const dbUser = s(opts.dbRootUser, "root");
    const dbPass = s(opts.dbRootPassword);
    // >>> No password → REFUSE (return null). A spawned `bench restore` with no --db-root-password
    // would prompt on stdin and hang the job forever. The POST handler first fills dbRootPassword
    // from the project's SAVED creds; if there's still none, restore stays disabled (no command).
    if (!dbPass) return null;
    const args = ["--site", site, "restore", file, "--db-root-username", dbUser, "--db-root-password", dbPass, "--force"];
    return [{ title: `Restore ${site} from ${file}`, cmd: "bench", args, cwd: bench, secretArgs: [dbPass] }];
  }
  if (kind === "frappe-serve") {
    return [{ title: "Start the bench (bench start)", cmd: "bench", args: ["start"], cwd: bench }];
  }
  if (kind === "frappe-install-app") {
    const app = s(opts.app);
    // >>> Validate the app name (defence-in-depth): shell:false already blocks shell injection, but
    // a name like "--force" or "../x" could be read by bench as an option/path. Apps are [a-z0-9_].
    if (!app || !/^[a-z][a-z0-9_]*$/i.test(app)) return null;
    const site = s(opts.siteName, "dev.localhost");
    const steps: CommandStep[] = [];
    // An app ALREADY in the bench (from the apps list) is installed onto a site without re-downloading;
    // a brand-new app (the "apps you could add" list) is downloaded first. `skipDownload` picks which.
    if (opts.skipDownload !== true) steps.push({ title: `Download ${app}`, cmd: "bench", args: ["get-app", app], cwd: bench });
    steps.push({ title: `Install ${app} on ${site}`, cmd: "bench", args: ["--site", site, "install-app", app], cwd: bench });
    return steps;
  }
  // ── Sync the site after an app update (a dev bench doesn't auto-apply an update to the site) ──
  if (kind === "frappe-migrate") {
    // Apply the apps' DB patches + schema changes to the site (new/changed doctypes, fields, data).
    const site = s(opts.siteName, "dev.localhost");
    return [{ title: `Migrate ${site}`, cmd: "bench", args: ["--site", site, "migrate"], cwd: bench }];
  }
  if (kind === "frappe-build") {
    // Rebuild JS/CSS bundles — for one app if given, else the whole bench.
    const app = s(opts.app);
    const named = app && /^[a-z][a-z0-9_]*$/i.test(app);
    return [{ title: named ? `Build ${app} assets` : "Build all app assets", cmd: "bench", args: named ? ["build", "--app", app] : ["build"], cwd: bench }];
  }
  if (kind === "frappe-clear-cache") {
    // Drop the site's cached bootinfo/assets so the new version is served.
    const site = s(opts.siteName, "dev.localhost");
    return [{ title: `Clear cache for ${site}`, cmd: "bench", args: ["--site", site, "clear-cache"], cwd: bench }];
  }
  return null;
}

/** Poll the current/last job for this project. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return json(getCommandJob(id) ?? { status: "idle" });
}

/** Start a job. Body: `{ kind, confirm?, dryRun?, ...options }`. */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const p = await (await getStore()).getProject(id);
  if (!p) return fail("project not found", 404);

  const b = await readJson<Record<string, unknown>>(req);
  const kind = typeof b.kind === "string" ? b.kind : "";
  const dryRun = b.dryRun === true;

  const bench = (typeof b.benchDir === "string" && b.benchDir.trim()) ? b.benchDir.trim() : benchRoot(p);
  if (!bench) return fail("this project has no bench folder — set one first");

  // >>> Restore reuses the project's SAVED DB creds when the caller didn't type a fresh password,
  // so "next run just works". Loaded server-side and never sent back to the browser; planFor then
  // marks it secret so it stays masked in every preview/log.
  if (kind === "frappe-restore") {
    const typedPass = typeof b.dbRootPassword === "string" && b.dbRootPassword.trim();
    const typedUser = typeof b.dbRootUser === "string" && b.dbRootUser.trim();
    if (!typedPass || !typedUser) {
      const saved = await getDbCreds(id);
      if (!typedPass && saved.password) b.dbRootPassword = saved.password;
      if (!typedUser && saved.user) b.dbRootUser = saved.user;
    }
  }

  const steps = planFor(kind, b, bench);
  if (!steps) return fail(`unknown or incomplete job kind "${kind}"`);

  // >>> A pure PLAN query: report EXACTLY what would run and change nothing — no job, no spawn.
  // It powers the up-front "this is the command" display, so a layman sees the precise command
  // before they ever confirm. Because the plan and the real run share planFor(), what's shown
  // here is byte-identical to what executes. It runs nothing, so it needs no confirmation.
  if (b.plan === true) {
    return json({
      plan: true,
      bench,
      // >>> argv is REDACTED — secrets (a DB root password) show as **** here, though the real run uses them.
      steps: steps.map((s) => ({ title: s.title, argv: [s.cmd, ...redactArgs(s.args, s.secretArgs)], cwd: s.cwd ?? null, needsSudo: !!s.needsSudo })),
    });
  }

  // >>> The gate: a real run changes this machine, so it needs an explicit human confirmation.
  if (!dryRun && b.confirm !== CONFIRM) {
    return json({
      needsConfirmation: true,
      kind, steps: steps.map((s) => ({ title: s.title, cmd: `${s.cmd} ${redactArgs(s.args, s.secretArgs).join(" ")}`, needsSudo: !!s.needsSudo })),
      hint: `This will change your machine. Re-send with { "confirm": "${CONFIRM}" } to run it, or { "dryRun": true } to see the steps without running anything.`,
    }, 409);
  }
  // The signature is stored on the job and returned by GET /run — so scrub any secret out of it
  // (belt-and-braces: the client already builds it secret-free, but never trust that on a value
  // that leaves the server on every poll).
  const rawSig = typeof b.sig === "string" ? b.sig.slice(0, 300) : undefined;
  const secrets = steps.flatMap((s) => s.secretArgs ?? []);
  const signature = rawSig ? secrets.reduce((s, sec) => (sec ? s.split(sec).join("****") : s), rawSig) : undefined;
  return json(startCommandJob({ projectId: id, kind, steps, dryRun, signature, label: steps[0]?.title }), 202);
}
