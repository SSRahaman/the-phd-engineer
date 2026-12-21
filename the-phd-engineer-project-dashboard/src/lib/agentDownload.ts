import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { deriveKey } from "./secret";
import { terminalInstall } from "./agentInstall";

export const agentPath = join(process.cwd(), "server", "phd-agent.tgz");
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

export function downloadCommand(base: string) {
  return existsSync(agentPath) ? terminalInstall(base, downloadTicket()) : null;
}
