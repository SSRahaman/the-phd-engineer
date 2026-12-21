// Read-only expiry check for the owner's paired computer. No access to the GitHub vault.
import { readConfigFile } from "../../the-phd-engineer/lib/config.mjs";

async function upcoming(dashboard) {
  const { url, token, deviceId } = readConfigFile();
  if (!deviceId || !token || !dashboard || url !== dashboard || !url.startsWith("https://") || new URL(url).origin !== url)
    throw new Error("Please verify the paired device and dashboard.");
  const response = await fetch(url + "/api/agent/github-reminders", {
    headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(45_000),
  });
  if (!response.ok) throw new Error("Unable to check the paired device.");
  const dates = (await response.json()).upcoming;
  if (!Array.isArray(dates)) throw new Error("Missing dates.");
  const now = Date.now(), day = 86_400_000;
  return dates.flatMap(date => {
    if (typeof date !== "string" || !Number.isFinite(Date.parse(date))) throw new Error("Invalid date.");
    const left = Date.parse(date) - now;
    if (left <= 0 || left > 7 * day) return [];
    return [{ expiresAt: new Date(date).toISOString(), windowDays: left <= day ? 1 : left <= 3 * day ? 3 : 7 }];
  });
}

try {
  console.log(JSON.stringify(await upcoming(process.argv[2])));
} catch {
  console.error("Could not check GitHub reminders. Check your PhD login, device status and dashboard connection.");
  process.exitCode = 1;
}
