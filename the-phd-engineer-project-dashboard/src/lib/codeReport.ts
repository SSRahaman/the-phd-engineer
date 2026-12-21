import type { LanguageStat } from "./store/types";
import type { GitRepoState } from "./deviceData";

export function languageShares(data: LanguageStat[]) {
  const rows = data.filter(d => d.bytes > 0 && Number.isSafeInteger(d.bytes)).sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
  const total = rows.reduce((sum, d) => sum + d.bytes, 0);
  // Distribute leftover tenths to the largest remainders so the displayed shares add to 100.
  const parts = rows.map(d => 1000 * d.bytes / total);
  const tenths = parts.map(Math.floor);
  const left = 1000 - tenths.reduce((sum, n) => sum + n, 0);
  const order = parts.map((v, i) => ({ i, remainder: v - tenths[i] })).sort((a, b) => b.remainder - a.remainder);
  for (const item of order.slice(0, left)) tenths[item.i]++;
  return { total, rows: rows.map((d, i) => ({ ...d, percent: tenths[i] / 10 })) };
}

export function compareDevice(r: GitRepoState, liveHash?: string) {
  const same = !!liveHash && r.lastCommit?.hash === liveHash;
  const stale = !!liveHash && !same && liveHash !== r.upstreamHash;
  const known = !!(r.upstream && !r.detached && r.comparisonKnown && r.upstreamHash && r.lastCommit);
  const result = (label: string, tone: "muted" | "warn" | "ok" = "muted", counts = false) => ({ label, tone, counts });
  if (!r.lastCommit) return result("No commit reported");
  if (r.detached || !r.upstream) return result("No tracking branch");
  if (same && r.dirty) return result("Commits match · local edits", "warn");
  if (same && !r.statusKnown) return result("Commits match · working tree unknown");
  if (same) return result("Up to date at the device report", "ok");
  if (stale) return result("GitHub changed · refresh the device report", "warn");
  if (!known) return result("Refresh the device report");
  if (!liveHash && r.fetchFailed) return result("Fetch failed · check the connection", "warn");
  if (r.ahead && r.behind) return result("Both sides have new commits", "warn", true);
  if (r.ahead) return result("Device ahead", "warn", true);
  if (r.behind) return result("Device behind", "warn", true);
  if (r.lastCommit.hash !== r.upstreamHash) return result("Commit history needs a refresh", "warn");
  return result(r.dirty ? "Local edits" : "Matches the last tracked commit", r.dirty ? "warn" : "muted", true);
}
