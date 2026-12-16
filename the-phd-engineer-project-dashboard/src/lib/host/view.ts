/**
 * What the Machine screen works out from an answer of `GET /api/host`.
 *
 * Pure, and safe in the browser: it imports types only, never `collect.ts` (which starts
 * processes) and never `service.ts` (which is server only). Every rule the screen follows is a
 * function here, so the rule can be tested without a browser.
 */
import type { HostAnswer, HostClaude, HostPoint, HostPort, HostSessionLink, HostSnapshot } from "./types";

/**
 * How often the screen asks while it is in view.
 *
 * >>> WHY 5 seconds: the server hands out one reading for 2 seconds (`REUSE_MS` in `collect.ts`),
 * so a phone, a laptop and a second tab together cost the machine at most one `ps` and one `lsof`
 * every 2 seconds, and usually one every 5. Faster would not show more: the figures are averages
 * over the time since the reading before.
 */
export const POLL_MS = 5000;

/** From this share upward a figure is called high, and from the second one very high. */
export const WARN_AT = 75;
export const DANGER_AT = 90;

export type Level = "ok" | "warn" | "danger";

/** `part` of `whole` as a whole percentage from 0 to 100; null when there is nothing to divide by. */
export function share(part: number, whole: number): number | null {
  if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((part / whole) * 100)));
}

/** A figure that could not be read is not an alarm: null is `ok`, and the screen shows no number. */
export function levelOf(percent: number | null): Level {
  if (percent === null || !Number.isFinite(percent)) return "ok";
  return percent >= DANGER_AT ? "danger" : percent >= WARN_AT ? "warn" : "ok";
}

/**
 * The load average against the number of cores.
 *
 * >>> WHY per core: a load of 6 is idle time on a 16-core machine and a queue on a 4-core one.
 * At one waiting program per core the machine is full (`warn`); at two it is behind (`danger`).
 */
export function loadLevel(load1: number, cores: number): Level {
  if (!Number.isFinite(load1) || !Number.isFinite(cores) || cores <= 0) return "ok";
  const perCore = load1 / cores;
  return perCore >= 2 ? "danger" : perCore >= 1 ? "warn" : "ok";
}

/** The worst of several verdicts: one alarm is enough. */
export function worst(...levels: Level[]): Level {
  return levels.includes("danger") ? "danger" : levels.includes("warn") ? "warn" : "ok";
}

/** The word shown beside a figure that is not fine. Colour never carries the meaning alone. */
export function levelWord(level: Level): string | null {
  return level === "danger" ? "Very high" : level === "warn" ? "High" : null;
}

/** A length of time in at most two units: `45 s`, `12 min`, `5 h 12 min`, `3 d 4 h`. */
export function duration(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec < 0) return "an unknown time";
  const s = Math.floor(sec);
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 === 0 ? `${h} h` : `${h} h ${min % 60} min`;
  const d = Math.floor(h / 24);
  return h % 24 === 0 ? `${d} d` : `${d} d ${h % 24} h`;
}

/** The system's name in the words people use for it. */
export function systemName(platform: string): string {
  return platform === "darwin" ? "macOS" : platform === "linux" ? "Linux" : platform;
}

/**
 * The points of a small line chart: `x,y` pairs for an SVG polyline in a box `width` by `height`.
 *
 * - A value that could not be read (null) is left out; the line joins its neighbours.
 * - `top` is the value drawn at the top edge. Percentages pass 100; counts pass nothing and the
 *   largest value is used, never less than 1, so a flat line of zeros sits on the bottom edge.
 * - Fewer than two values is no line at all: the caller shows words instead.
 */
export function sparkPoints(values: readonly (number | null)[], width: number, height: number, top?: number): string {
  const kept: { i: number; v: number }[] = [];
  values.forEach((v, i) => { if (v !== null && Number.isFinite(v)) kept.push({ i, v: Math.max(0, v) }); });
  if (kept.length < 2 || values.length < 2) return "";
  const ceiling = Math.max(1, top ?? 0, ...kept.map((k) => k.v));
  const step = width / (values.length - 1);
  const round = (n: number) => Math.round(n * 10) / 10;
  return kept.map((k) => `${round(k.i * step)},${round(height - (k.v / ceiling) * height)}`).join(" ");
}

/** How long the history on screen covers, in words; null with fewer than two points. */
export function historySpan(history: readonly HostPoint[]): string | null {
  if (history.length < 2) return null;
  return duration((history[history.length - 1].at - history[0].at) / 1000);
}

/** The ports another device can connect to. These are the ones the owner should recognise. */
export function networkPorts(ports: readonly HostPort[]): HostPort[] {
  return ports.filter((p) => p.reach === "network");
}

export interface ClaudeRow extends HostClaude { session: HostSessionLink | null }

/** Each running Claude Code program with the session linked to its folder, if there is one. */
export function claudeRows(snapshot: Pick<HostSnapshot, "claude">, sessions: Readonly<Record<string, HostSessionLink>>): ClaudeRow[] {
  return snapshot.claude.map((c) => ({ ...c, session: Object.hasOwn(sessions, String(c.pid)) ? sessions[String(c.pid)] : null }));
}

/**
 * Is this body an answer of the route?
 *
 * >>> WHY check at all: the screen is reached through a tunnel or a private network when the
 * owner travels. Those can answer 200 with a page of their own (a sign-in wall, an error page as
 * JSON). Drawing such a body as a reading would show an empty machine. It is treated as a failed
 * request instead, and the last real reading stays on screen.
 */
export function isHostAnswer(body: unknown): body is HostAnswer {
  if (typeof body !== "object" || body === null) return false;
  const b = body as Record<string, unknown>;
  if (b.available === false) return (b.reason === "platform" || b.reason === "sign-in") && typeof b.message === "string";
  if (b.available !== true) return false;
  const s = b.snapshot as Record<string, unknown> | null | undefined;
  return typeof s === "object" && s !== null && typeof s.at === "string" && typeof s.machine === "object" && s.machine !== null
    && Array.isArray(s.programs) && Array.isArray(s.ports) && Array.isArray(s.claude) && Array.isArray(s.history)
    && Array.isArray(s.disks) && Array.isArray(s.unavailable) && typeof s.cpu === "object" && s.cpu !== null
    && typeof b.sessions === "object" && b.sessions !== null;
}

/** Why the person may not see the machine, in the screen's words. */
export interface Refusal { title: string; body: string }

export function refusalFor(status: number): Refusal {
  if (status === 401) return { title: "Sign in to see this machine.", body: "Your sign-in has ended. Sign in again and come back to this page." };
  return {
    title: "Only an admin can see this machine.",
    body: "This page lists the programs that run on the machine and the ports that are open, so it is limited to people with the admin permission.",
  };
}

/** What the screen holds between two requests. */
export interface ViewState {
  /** The last answer that arrived, kept while later requests fail. */
  answer: HostAnswer | null;
  /** Set when the server refused this person. */
  refusal: Refusal | null;
  /** The newest request failed: what is on screen is older than it looks. */
  failed: boolean;
}
export const START: ViewState = { answer: null, refusal: null, failed: false };

export type Arrival =
  | { kind: "answer"; answer: HostAnswer }
  | { kind: "refused"; status: number }
  | { kind: "failed" };

/**
 * What the screen shows after a request ends.
 *
 * >>> RULE: a refusal clears the reading. If the person signed out in another tab, or an owner
 * took their admin permission away, the machine's figures must not stay on a screen they may no
 * longer read. A phone left on a table is the case this is for.
 * >>> RULE: a failed request keeps the reading. A train tunnel is not a reason to blank the page;
 * the screen says the figures are old and shows when they were read.
 */
export function arrive(state: ViewState, a: Arrival): ViewState {
  if (a.kind === "answer") return { answer: a.answer, refusal: null, failed: false };
  if (a.kind === "refused") return { answer: null, refusal: refusalFor(a.status), failed: false };
  return { ...state, failed: true };
}

/**
 * Should the screen keep asking on its timer?
 *
 * Not after a refusal, and not after "there is no machine view here": neither changes without a
 * sign-in or a restart, and asking a server every 5 seconds for a refusal is noise in its log.
 * The screen still asks once whenever the tab comes back into view.
 */
export function keepsAsking(state: ViewState): boolean {
  if (state.refusal) return false;
  if (state.answer && !state.answer.available) return false;
  return true;
}
