"use client";
import { ShareAccess } from "../ShareAccess";
import { Suspense, useCallback } from "react";
import { useRouter } from "next/navigation";
import type { Project } from "@/lib/store/types";
import { frameworkLabel, hasFramework } from "@/lib/frameworks";
import { useBoard } from "../board/useBoard";
import { BoardView } from "../board/BoardView";
import type { BoardData } from "../board/model";
import { ClaudeFiles } from "../sessions/ClaudeFiles";
import { SessionList } from "../sessions/SessionList";
import { FilesList } from "../files/FilesList";
import { AssetsTab } from "../AssetsTab";
import { PromptTab } from "../PromptTab";
import { EmptyState } from "../ui/EmptyState";
import { PageHeader } from "../ui/PageHeader";
import { Swatch } from "../ui/Swatch";
import { SubTabs, Tabs, useTabParam } from "../ui/Tabs";
import { ActivityTab } from "./ActivityTab";
import { CodeTab } from "./CodeTab";
import { KnowledgeTab } from "./KnowledgeTab";
import { OverviewTab } from "./OverviewTab";
import { SopTab } from "./SopTab";
import { standingRules } from "@/lib/standingRules";

/*
  The project page: ONE row of primary tabs, in the URL (`?tab=`), with a second level where a tab
  holds several things (`?sub=`). A reload or a shared link lands on the same tab.

  >>> The project itself comes from the server on every render (it is never copied into state):
  after a change the page asks the server again (`router.refresh()`), and the live feed does the
  same when a device pushes a new index. One source, so two tabs can never disagree about it.
*/

export interface IndexInfo { deviceName: string | null; at: string; fileCount: number }

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "board", label: "Board" },
  { id: "sop", label: "SOP" },
  { id: "prompt", label: "Prompt" },
  { id: "sessions", label: "Sessions" },
  { id: "code", label: "Code" },
  { id: "knowledge", label: "Knowledge" },
  { id: "files", label: "Files" },
  { id: "activity", label: "Activity" },
] as const;
type TabId = (typeof TABS)[number]["id"];

const SESSION_TABS = [{ id: "sessions", label: "Sessions" }, { id: "memory", label: "Memory & skills" }] as const;
const FILE_TABS = [{ id: "attachments", label: "Attachments" }, { id: "assets", label: "Assets" }] as const;

/** A second-level choice belongs to its tab: leaving the tab takes `?sub=` out of the URL. */
function dropParam(name: string): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(name)) return;
  url.searchParams.delete(name);
  window.history.replaceState(null, "", url);
}

interface Props {
  project: Project;
  canAssignAccounts?: boolean;
  board: BoardData | null;
  index: IndexInfo | null;
  hasRust: boolean;
}

type ProjectTabs = Omit<Props, "board">;

export function ProjectPage({ board, ...props }: Props) {
  // The tabs read the URL (useSearchParams), which needs a Suspense boundary.
  return (
    <Suspense fallback={<Header project={props.project} />}>
      {board ? <ProjectWithBoard key={board.id} initial={board} {...props} /> : <Tabbed {...props} />}
    </Suspense>
  );
}

function ProjectWithBoard({ initial, ...props }: ProjectTabs & { initial: BoardData }) {
  // >>> One live snapshot drives the project badge, Overview and lanes across tab changes.
  const state = useBoard(initial);
  return <Tabbed {...props} board={state} />;
}

function Header({ project, children }: { project: Project; children?: React.ReactNode }) {
  const framework = frameworkLabel(project.framework);
  return (
    <PageHeader
      actions={<ShareAccess type="project" targetId={project.id} />}
      back={{ href: "/projects", label: "Projects" }}
      title={<span className="title-line"><Swatch color={project.brandColor} />{project.name}</span>}
      meta={<><span className="ref">#{project.ref}</span>{framework && <span>{framework}</span>}</>}
    >
      {children}
    </PageHeader>
  );
}

function Tabbed({ project, canAssignAccounts, board, index, hasRust }: ProjectTabs & { board?: ReturnType<typeof useBoard> }) {
  const openCards = board?.openCards.length ?? 0;
  const router = useRouter();
  const refresh = useCallback(() => router.refresh(), [router]);
  const [tab, setTab] = useTabParam<TabId>("tab", TABS, "overview");
  const [sessionTab, setSessionTab] = useTabParam("sub", SESSION_TABS, "sessions");
  const [fileTab, setFileTab] = useTabParam("sub", FILE_TABS, "attachments");
  const isBench = hasFramework(project.framework, "frappe");
  const tabs = TABS.map((t) => (t.id === "board" && board ? { ...t, count: openCards } : t));

  return (
    <>
      <Header project={project}>
        <Tabs tabs={tabs} value={tab} param="tab" label="Project sections" idBase="project"
          onChange={(id) => { dropParam("sub"); setTab(id as TabId); }} />
      </Header>

      <div className="tab-panel" role="tabpanel" id={`project-panel-${tab}`} aria-labelledby={`project-tab-${tab}`}>
        {tab === "overview" && <OverviewTab project={project} canAssignAccounts={canAssignAccounts} index={index} openCards={openCards} onChanged={refresh} />}

        {tab === "board" && (board
          ? <BoardView state={board} isBench={isBench} />
          : <div className="panel"><EmptyState title="This project has no board." /></div>)}

        {tab === "sop" && <SopTab projectId={project.id} defaultApp={project.frappeApp} rules={standingRules(project)} />}
        {tab === "prompt" && <PromptTab projectId={project.id} defaultApp={project.frappeApp} />}

        {tab === "sessions" && (
          <div className="stack">
            <div className="toolbar"><SubTabs tabs={SESSION_TABS} value={sessionTab} onChange={(id) => setSessionTab(id as typeof sessionTab)} param="sub" label="Sessions" /></div>
            {sessionTab === "sessions" ? <SessionList projectId={project.id} /> : <ClaudeFiles projectId={project.id} />}
          </div>
        )}

        {tab === "code" && <CodeTab project={project} index={index} hasRust={hasRust} onChanged={refresh} />}
        {tab === "knowledge" && <KnowledgeTab project={project} />}

        {tab === "files" && (
          <div className="stack">
            <div className="toolbar"><SubTabs tabs={FILE_TABS} value={fileTab} onChange={(id) => setFileTab(id as typeof fileTab)} param="sub" label="Files" /></div>
            {fileTab === "attachments"
              ? <FilesList projectId={project.id} />
              : <AssetsTab projectId={project.id} logoAssetId={project.logoAssetId} features={project.features} palette={project.palette} defaultApp={project.frappeApp} onChanged={refresh} />}
          </div>
        )}

        {tab === "activity" && <ActivityTab projectId={project.id} />}
      </div>
    </>
  );
}
