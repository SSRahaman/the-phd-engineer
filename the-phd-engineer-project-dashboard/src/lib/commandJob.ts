import "server-only";
import { spawn } from "node:child_process";

/*
  Long-running COMMAND jobs — the shared engine behind every "do something on this machine"
  feature (set up a bench, update apps, install an app, back up or restore a site, start/stop
  a server). One runner, so those features stay thin and behave identically.

  Modelled on `indexJob`: a module-level registry + a detached run, polled by the UI. The
  difference is that these jobs SHELL OUT, so the rules below are the load-bearing part.

  >>> RESTRICTION (the security boundary): a caller NEVER supplies a command string. It picks a
  `kind` and options; the SERVER builds the argv from them (see the plan builders in the feature
  libs). Commands run with `spawn` + an ARGUMENT ARRAY and `shell: false`, so a path, branch or
  app name can never become shell injection. Accepting a raw command here would be remote code
  execution on the user's machine — do not add it.

  >>> RESTRICTION: never run `sudo`, and never prompt for a password. A step that genuinely needs
  root is NOT executed — it is reported to the user with the exact command to run themselves
  (see `needsSudo` on a step). Silently escalating on someone's machine is not ours to do.

  >>> RULE: a job must be CONFIRMED to start. These change the user's machine, so the API layer
  requires an explicit confirmation from a human before calling `startCommandJob` — and a
  dry run (`dryRun: true`) executes nothing, it only reports what WOULD run.
*/

export interface CommandStep {
  title: string;
  cmd: string;
  args: string[];
  cwd?: string;
  /** True when this step would need root — it is reported, never executed. */
  needsSudo?: boolean;
  /** Literal arg VALUES that are secrets (e.g. a DB root password). They are passed to the real
   *  spawn as-is, but MASKED wherever the command is shown — the streamed log, the dry-run
   *  preview and the up-front plan — so a credential never leaks through those surfaces. */
  secretArgs?: string[];
}

/** Mask any arg that is a declared secret — for display/logging only; the real spawn uses `args`. */
export const redactArgs = (args: string[], secrets?: string[]): string[] =>
  secrets?.length ? args.map((a) => (secrets.includes(a) ? "****" : a)) : args;

export interface CommandJob {
  id: string;
  projectId: string;
  kind: string;
  /** A stable identity for THIS action (kind + its options), so a RunJob can tell whether the
   *  project's in-flight job is its own or a different one — the board has many RunJobs (per-app
   *  update, install, backup…) but only ONE job runs per project at a time. */
  signature?: string;
  /** Human label for the running job (the first step's title) — shown when another RunJob is
   *  blocked because this one is running. */
  label?: string;
  status: "running" | "done" | "failed" | "skipped";
  dryRun: boolean;
  phase: string;
  stepIndex: number;
  totalSteps: number;
  /** Streamed output, newest last. Capped so a chatty build can't grow without bound. */
  lines: string[];
  /** Steps that need root — surfaced for the user to run themselves. */
  manualSteps: CommandStep[];
  startedAt: string;
  finishedAt?: string;
  exitCode?: number;
  error?: string;
}

const MAX_LINES = 2000;
const jobs = new Map<string, CommandJob>();

/** The current/last command job for a project (the poll target). */
export function getCommandJob(projectId: string): CommandJob | null {
  return jobs.get(projectId) ?? null;
}

/** Start a command job, or return the one already in flight for this project. */
export function startCommandJob(input: {
  projectId: string; kind: string; steps: CommandStep[]; dryRun?: boolean; signature?: string; label?: string;
}): CommandJob {
  const existing = jobs.get(input.projectId);
  if (existing && existing.status === "running") return existing;

  const job: CommandJob = {
    id: `${input.projectId}-${input.kind}`,
    projectId: input.projectId,
    kind: input.kind,
    signature: input.signature,
    label: input.label ?? input.steps[0]?.title,
    status: "running",
    dryRun: !!input.dryRun,
    phase: "starting",
    stepIndex: 0,
    totalSteps: input.steps.length,
    lines: [],
    // >>> Redact here too: manualSteps is a SEPARATE copy the UI renders ("run these yourself"),
    // so a secret-bearing needsSudo step must not carry the raw value into it.
    manualSteps: input.steps.filter((s) => s.needsSudo).map((s) => ({ ...s, args: redactArgs(s.args, s.secretArgs) })),
    startedAt: new Date().toISOString(),
  };
  jobs.set(input.projectId, job);
  void run(job, input.steps); // detached — do not await
  return job;
}

const push = (job: CommandJob, line: string) => {
  job.lines.push(line);
  if (job.lines.length > MAX_LINES) job.lines.splice(0, job.lines.length - MAX_LINES);
};

async function run(job: CommandJob, steps: CommandStep[]) {
  try {
    for (const [i, step] of steps.entries()) {
      job.stepIndex = i + 1;
      job.phase = step.title;

      // >>> Never push a raw secret into the streamed log — mask declared secretArgs first.
      const shown = redactArgs(step.args, step.secretArgs).join(" ");
      if (step.needsSudo) {
        // Reported, never executed — the user runs privileged steps themselves.
        push(job, `— SKIPPED (needs your password): ${step.cmd} ${shown}`);
        continue;
      }
      if (job.dryRun) {
        push(job, `$ ${step.cmd} ${shown}${step.cwd ? `   [in ${step.cwd}]` : ""}`);
        continue;
      }
      push(job, `$ ${step.cmd} ${shown}`);
      const code = await exec(job, step);
      if (code !== 0) {
        job.status = "failed";
        job.exitCode = code;
        job.error = `"${step.title}" failed (exit ${code})`;
        job.finishedAt = new Date().toISOString();
        return;
      }
    }
    job.status = "done";
    job.phase = job.dryRun ? "dry run complete — nothing was changed" : "finished";
    job.exitCode = 0;
    job.finishedAt = new Date().toISOString();
  } catch (e) {
    job.status = "failed";
    job.error = (e as Error).message;
    job.finishedAt = new Date().toISOString();
  }
}

/** Run one step, streaming stdout+stderr into the job. Resolves with the exit code. */
function exec(job: CommandJob, step: CommandStep): Promise<number> {
  return new Promise((resolve) => {
    // shell:false + argv array — a path or branch name can never become shell syntax.
    // >>> stdin is IGNORED: a spawned bench has no TTY, so any interactive prompt (a password,
    // a "continue anyway?", an overwrite confirm) must get EOF and make the command FAIL FAST.
    // With the default open stdin pipe the child would block on that read and hang the job
    // forever — wedging every future job for this project (see startCommandJob's in-flight guard).
    const child = spawn(step.cmd, step.args, { cwd: step.cwd, shell: false, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
    // >>> Mask any secret the CHILD echoes — bench can print a failing `mysql --password=…` line
    // to stderr, so masking only our own echo line is not enough. Substring-replace every secret.
    const mask = (l: string) => (step.secretArgs?.length ? step.secretArgs.reduce((s, sec) => (sec ? s.split(sec).join("****") : s), l) : l);
    // >>> Buffer partial lines per stream: a secret could straddle a read-chunk boundary (~64KB),
    // so we only mask+push COMPLETE lines — keeping the trailing partial for the next chunk — so a
    // token is always whole before mask() runs. Leftovers are flushed on close.
    let outBuf = "", errBuf = "";
    const feed = (prev: string, buf: Buffer): string => {
      const parts = (prev + buf.toString()).split("\n");
      const rest = parts.pop() ?? "";
      for (const l of parts) if (l.trim()) push(job, mask(l));
      return rest;
    };
    child.stdout?.on("data", (b: Buffer) => { outBuf = feed(outBuf, b); });
    child.stderr?.on("data", (b: Buffer) => { errBuf = feed(errBuf, b); });
    child.on("error", (err) => { push(job, mask(`! ${err.message}`)); resolve(127); });
    child.on("close", (code) => {
      for (const rest of [outBuf, errBuf]) if (rest.trim()) push(job, mask(rest)); // flush trailing partials
      resolve(code ?? 1);
    });
  });
}
