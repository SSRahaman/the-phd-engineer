"use client";
import { useState } from "react";
import type { Project, LanguageStat } from "@/lib/store/types";
import { languageShares } from "@/lib/codeReport";
import { normalizeRepoUrl } from "@/lib/repoUrl";
import { humanBytes, plural } from "@/lib/fmt";
import { LoadFailed } from "../ui/LoadFailed";
import { useFetched } from "../ui/useFetched";
import { RelativeTime } from "../ui/RelativeTime";

type Answer = { languages: LanguageStat[]; checkedAt: string };
const colors = ["var(--language-1)", "var(--language-2)", "var(--language-3)", "var(--language-4)", "var(--language-5)", "var(--language-6)", "var(--language-7)", "var(--language-8)"];

export function Languages({ project: p, compact = false }: { project: Project; compact?: boolean }) {
  const local = p.dirTree?.languages;
  const repo = normalizeRepoUrl(p.repoUrl);
  const github = repo.host === "github" && !!repo.webUrl;
  const [preferRemote, setRemote] = useState(false);
  const remote = github && (!local?.length || preferRemote);
  const { data, failed, reload } = useFetched<Answer>(remote ? "/api/projects/" + p.id + "/git/report" : null);
  const { rows, total } = languageShares(remote ? data?.languages ?? [] : local ?? []);
  const totalFiles = rows.reduce((sum, d) => sum + (d.files ?? 0), 0);
  if (compact && !github && !local?.length) return null;
  const limit = compact ? 4 : rows.length;
  const when = remote ? data?.checkedAt : p.indexedAt;
  return (
    <section className="panel" aria-labelledby="languages-heading">
      <header className="panel-header">
        <h2 className="section-title" id="languages-heading">Languages</h2>
        {compact ? <a className="link" href={"/projects/" + p.id + "?tab=code&sub=languages"}>Full report</a> : (
          <div className="cluster">
            {github && !!local?.length && <button type="button" className="btn btn-sm" onClick={() => setRemote(!remote)}>{remote ? "Show device" : "Show GitHub"}</button>}
            {remote && <button type="button" className="btn btn-sm" onClick={reload}>Refresh GitHub</button>}
          </div>
        )}
      </header>
      <div className="stack-sm">
        <p className="meta">{remote ? "GitHub" : "Device index"}{when && <> · <RelativeTime iso={when} /></>}{total > 0 && <> · {humanBytes(total)}{!remote && <> · {plural(totalFiles, "source file")}</>}</>}</p>
        {rows.length > 0 ? <>
          <svg className="language-bar" viewBox="0 0 1000 10" preserveAspectRatio="none" aria-hidden="true">
            {rows.map((row, i) => <rect key={row.name} x={rows.slice(0, i).reduce((v, d) => v + Math.round(d.percent * 10), 0)} width={Math.round(row.percent * 10)} height={10} fill={colors[i % colors.length]} />)}
          </svg>
          <ul className="language-list">
            {rows.slice(0, limit).map((row, i) => <li key={row.name}>
              <svg width="10" height="10" aria-hidden="true"><circle r="5" cx="5" cy="5" fill={colors[i % colors.length]} /></svg>
              <span className="grow">{row.name}</span>
              {!compact && <span className="meta">{row.files !== undefined && <>{plural(row.files, "file")} · </>}{humanBytes(row.bytes)}</span>}
              <strong>{row.percent === 0 ? "<0.1" : row.percent.toFixed(1)}%</strong>
            </li>)}
          </ul>
          {rows.length > limit && <span className="meta">+ {rows.length - limit} more in the full report</span>}
          <p className="hint">Share of recognized source bytes. {remote ? "GitHub classifies the repository’s code." : "File extensions determine the language. Common build and dependency folders are skipped."}</p>
        </> : failed?.status !== 0 && <p className="muted" role="status">{remote ? data === undefined ? "Checking GitHub…" : data === null ? "Could not read GitHub. Check the repository and account permissions." : "GitHub reported no languages." : local ? "No recognized source files in this index." : "No language report yet."}</p>}
        {failed && (failed.stale || failed.status === 0) && <LoadFailed what="The languages" line {...failed} />}
        {!remote && p.dirTree?.languagesPartial && <p className="notice">Partial report. Some files or folders could not be counted.</p>}
        {!compact && <p className="hint">To refresh the device report, run <code className="code">phd index</code> in the linked folder.</p>}
      </div>
    </section>
  );
}
