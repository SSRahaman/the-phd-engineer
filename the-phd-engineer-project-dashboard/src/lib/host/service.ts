import "server-only";
import os from "node:os";
import { listSessions } from "../claude/sessions";
import { listDevices } from "../devices";
import { authRequired } from "../runtime";
import { hostViewAvailable } from "./available";
import { readHost, startHostSampler } from "./collect";
import { linkSessions } from "./link";
import type { HostAnswer, HostSessionLink, HostSnapshot } from "./types";

/*
  What `GET /api/host` answers, and whether there is anything to answer.

  >>> RULE: the machine view exists only where sign-in is required (`authRequired()`: hosted, or
  `PHD_AUTH=required`). `machineViewOn()` in lib/runtime.ts is the same rule in one word, for
  the navigation.
  >>> WHY stricter than the rest of the open local dashboard: without sign-in the dashboard trusts
  its own browser page by a header any program can send, and it answers on the local network
  too (an IP address, a one-word computer name). That is accepted for the owner's notes. A list
  of the programs running on the machine and of its open ports is a map for someone who should
  not be there, so it is given only to a person who proved who they are.
*/

const WHY_NOT = {
  cloudRun: "This dashboard runs on Cloud Run, where there is no machine of yours to show. The Machine screen appears when the dashboard is hosted on a computer of your own.",
  system: "The Machine screen reads macOS and Linux. This computer runs neither.",
  signIn: "The Machine screen needs sign-in to be on. Without sign-in this dashboard also answers other devices on the same network, and the list of programs and open ports is not for them. Set PHD_AUTH=required, restart the dashboard and sign in.",
} as const;

/** Sessions looked at when linking running Claude Code programs to stored sessions. */
const SESSION_WINDOW = 200;

/**
 * The stored sessions that go with the running Claude Code programs. Never throws: a database
 * that is slow or down must not take the machine's own figures off the screen with it.
 */
async function sessionLinks(snapshot: HostSnapshot): Promise<Record<string, HostSessionLink>> {
  if (!snapshot.claude.some((c) => c.folder)) return {};
  try {
    const name = os.hostname().toLowerCase();
    const here = new Set((await listDevices()).filter((d) => (d.hostname ?? "").toLowerCase() === name).map((d) => d.id));
    if (!here.size) return {};
    return linkSessions(snapshot.claude, await listSessions({ limit: SESSION_WINDOW }), { home: os.homedir(), deviceIds: here });
  } catch {
    return {};
  }
}

export async function hostAnswer(): Promise<HostAnswer> {
  if (!hostViewAvailable()) return { available: false, reason: "platform", message: process.env.K_SERVICE ? WHY_NOT.cloudRun : WHY_NOT.system };
  if (!authRequired()) return { available: false, reason: "sign-in", message: WHY_NOT.signIn };
  // Started on the first look, not at start-up: a dashboard nobody watches reads nothing.
  startHostSampler();
  const snapshot = await readHost();
  return { available: true, snapshot, sessions: await sessionLinks(snapshot) };
}
