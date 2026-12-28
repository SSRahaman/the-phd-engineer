"use client";
import { hasFramework } from "@/lib/frameworks";
import type { Project } from "@/lib/store/types";
import { DirBubble } from "../DirBubble";
import { FrappeTab } from "../FrappeTab";
import { GitTab } from "../GitTab";
import { StackTab } from "../StackTab";
import { RelativeTime } from "../ui/RelativeTime";
import { SubTabs, useTabParam } from "../ui/Tabs";
import { FeaturesTab } from "./FeaturesTab";
import { NoIndex, NoOwnApp } from "./NoIndex";
import type { IndexInfo } from "./ProjectPage";
import { Languages } from "./Languages";
import { RustTab } from "./RustTab";

/*
  Code — what the index knows: features, the stack, the directory map, git, and the views a
  framework adds (the apps of a Frappe bench, the crates of a Rust workspace).

  >>> Everything here was computed on a device and pushed. The line under the sub-tabs says how
  old the index is and which device sent it; git, Frappe and Rust carry their own stamp because a
  different device may have sent each. Below it stands what the limits of `phd` left out of a very large
  project (#card1801): the lists look complete without it.
*/

export function CodeTab({ project: p, index, hasRust, onChanged }: { project: Project; index: IndexInfo | null; hasRust: boolean; onChanged: () => void }) {
  const tabs = [
    { id: "features", label: "Features" },
    { id: "stack", label: "Stack" },
    { id: "languages", label: "Languages" },
    { id: "directory", label: "Directory" },
    { id: "git", label: "Git" },
    ...(hasFramework(p.framework, "frappe") ? [{ id: "frappe", label: "Frappe" }] : []),
    ...(hasRust ? [{ id: "rust", label: "Rust" }] : []),
  ];
  const [sub, setSub] = useTabParam("sub", tabs, "features");
  const indexed = sub === "features" || sub === "stack" || sub === "directory";
  const noOwnApp = hasFramework(p.framework, "frappe") && index?.fileCount === 0;

  return (
    <div className="stack">
      <div className="toolbar">
        <SubTabs tabs={tabs} value={sub} onChange={setSub} param="sub" label="Code" />
        {indexed && index && (
          <span className="meta push-end">{index.fileCount.toLocaleString("en-US")} files, indexed <RelativeTime iso={index.at} /> by {index.deviceName ?? "a device"}</span>
        )}
      </div>
      {indexed && index?.leftOut && <p className="hint">This is not the whole project. {index.leftOut.join(". ")}.</p>}

      {sub === "features" && (noOwnApp ? <NoOwnApp /> : <FeaturesTab project={p} />)}
      {sub === "stack" && <StackTab projectId={p.id} libraries={p.libraries} tech={p.techStack} />}
      {sub === "languages" && <Languages key={p.repoUrl} project={p} />}
      {sub === "directory" && (noOwnApp ? <NoOwnApp /> : p.dirTree ? <DirBubble tree={p.dirTree} /> : <NoIndex />)}
      {sub === "git" && <GitTab projectId={p.id} app={p.frappeApp} />}
      {sub === "frappe" && <FrappeTab projectId={p.id} frappeApp={p.frappeApp} onChange={onChanged} />}
      {sub === "rust" && <RustTab projectId={p.id} />}
    </div>
  );
}
