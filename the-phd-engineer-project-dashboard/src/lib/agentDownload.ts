import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { deriveKey } from "./secret";
import { skillInstall, terminalInstall } from "./agentInstall";

export const agentPath = join(process.cwd(), "server", "phd-agent.tgz");
// >>> Match the notice to the bytes Connect actually serves. An older or partial
// deployment without a matching manifest must not advertise an upgrade.
let checked: Promise<string | null> | undefined;
export function packagedVersion(): Promise<string | null> {
  return checked ??= readPackageVersion(agentPath);
}

export async function readPackageVersion(path: string): Promise<string | null> {
  try {
    const { version, sha256 } = JSON.parse(await readFile(path + ".json", "utf8"));
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) return null;
    const digest = createHash("sha256").update(await readFile(path)).digest("hex");
    return digest === sha256 ? version : null;
  } catch { return null; }
}

const lifetime = 15 * 60 * 1000;

// A fresh terminal has no browser cookie. This short-lived ticket only opens
// the packaged agent, and travels in a header so it stays out of URL logs.
function signature(expires: string) {
  return createHmac("sha256", deriveKey("agent-download")).update(expires).digest("base64url");
}
export function downloadTicket(now = Date.now()) {
  const expires = String(now + lifetime);
  return expires + "." + signature(expires);
}

export function validDownloadTicket(value: string | null, now = Date.now()) {
  const parts = /^(\d{13})\.([\w-]{43})$/.exec(value ?? "");
  if (!parts || Number(parts[1]) <= now || Number(parts[1]) > now + lifetime) return false;
  return timingSafeEqual(Buffer.from(parts[2]), Buffer.from(signature(parts[1])));
}

/** The commands Connect shows, both with one fresh ticket. Null when this deployment has no package. */
export function downloadCommands(base: string): { agent: string; skill: string } | null {
  if (!existsSync(agentPath)) return null;
  const ticket = downloadTicket();
  const agent = terminalInstall(base, ticket), skill = skillInstall(base, ticket);
  return agent && skill ? { agent, skill } : null;
}
