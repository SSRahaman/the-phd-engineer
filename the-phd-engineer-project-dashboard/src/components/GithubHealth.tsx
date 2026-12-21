"use client";

import Link from "next/link";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { DAY, deadline, type GithubStatus } from "@/lib/githubStatus";
import { fmtDateTime, plural } from "@/lib/fmt";
import { useRuntime } from "./RuntimeProvider";
import { toast } from "./Toaster";
import { Badge } from "./ui/Badge";
import { RelativeTime } from "./ui/RelativeTime";
import { useFetched } from "./ui/useFetched";

const endpoint = "/api/settings/forge/status";
const Health = createContext<{
  data: { statuses: GithubStatus[] } | null | undefined;
  reload: () => void;
  now: number;
}>({ data: undefined, reload: () => {}, now: 0 });

export function useGithubHealth() { return useContext(Health); }

function remaining(ms: number) {
  if (ms <= 3_600_000) return "within an hour";
  if (ms <= DAY) return "within " + plural(Math.ceil(ms / 3_600_000), "hour");
  return "within " + plural(Math.ceil(ms / DAY), "day");
}

export function GithubHealthProvider({ children }: { children: ReactNode }) {
  const { user, authRequired } = useRuntime();
  const enabled = !authRequired || user?.role === "owner";
  const { data, reload } = useFetched<{ statuses: GithubStatus[] }>(enabled ? endpoint : null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const update = () => { if (!document.hidden) { setNow(Date.now()); reload(); } };
    const timer = window.setInterval(update, 60 * 60_000);
    document.addEventListener("visibilitychange", update);
    window.addEventListener("github-connected", update);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("github-connected", update);
    };
  }, [enabled, reload]);

  // Tick locally so warnings appear on time without repeatedly checking GitHub.
  const hasDate = data?.statuses.some(s => s.expiresAt);
  useEffect(() => {
    if (!hasDate) return;
    const tick = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(tick);
  }, [hasDate]);

  const items = (data?.statuses ?? []).map(s => deadline(s, now));
  const due = items.filter(s => s.due);
  const invalid = items.filter(s => s.state === "invalid" || s.state === "expired").length;
  return (
    <Health.Provider value={{ data, reload, now }}>
      {(invalid > 0 || due.length > 0) && (
        <div className="page github-reminder">
          <div className="notice notice-action" role="status">
            <span>
              {invalid > 0 && <strong>{plural(invalid, "GitHub credential")} {invalid === 1 ? "needs" : "need"} renewal. </strong>}
              {due.length === 1 && <strong>A GitHub token expires {remaining(due[0].left)}. </strong>}
              {due.length > 1 && <strong>{due.length} GitHub tokens expire soon. The first expires {remaining(Math.min(...due.map(s => s.left)))}. </strong>}
              Update access to keep your projects connected.
            </span>
            <Link className="link" href="/settings?tab=git">Review Git credentials</Link>
          </div>
        </div>
      )}
      {children}
    </Health.Provider>
  );
}

const labels = { active: "Active", expired: "Expired", invalid: "Invalid or revoked", unknown: "Could not verify" };
export function GithubHealthRow({ id, name }: { id: string; name: string }) {
  const { data, reload, now } = useGithubHealth();
  const [busy, setBusy] = useState(false);
  const status = data?.statuses.find(s => s.id === id);
  const info = status && deadline(status, now);

  async function check() {
    setBusy(true);
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) });
      if (!response.ok) throw new Error();
      const result: GithubStatus = (await response.json()).statuses[0];
      toast("GitHub access · " + labels[result.state], result.state === "active" ? "success" : "info");
    } catch {
      toast("Could not check GitHub access. Try again later.", "error");
    } finally {
      setBusy(false);
      reload();
    }
  }

  return (
    <span className="row-meta">
      {status && info ? <>
        <Badge tone={info.state === "active" ? "ok" : info.state === "unknown" ? "neutral" : "danger"}>{labels[info.state]}</Badge>
        {info.due && <Badge tone="warn">Expires {remaining(info.left)}</Badge>}
        {status.expiresAt ?
          <time dateTime={status.expiresAt} title={status.expiresAt}>{info.state === "invalid" ? "Expiry date " : info.state === "expired" || info.due ? "" : "Expires "}{fmtDateTime(status.expiresAt)}</time> :
          <span>{info.state === "active" ? "No expiry reported" : "Expiry unknown"}</span>}
        <span>Checked <RelativeTime iso={status.checkedAt} /></span>
      </> : <span>{data === undefined ? "Checking GitHub…" : "Status unavailable"}</span>}
      <button type="button" className="link" disabled={busy || data === undefined} aria-label={"Check status for " + name} onClick={() => void check()}>
        {busy ? "Checking…" : "Check status"}
      </button>
    </span>
  );
}
