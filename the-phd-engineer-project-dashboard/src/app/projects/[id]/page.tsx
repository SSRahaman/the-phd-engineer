import { hasFramework } from "@/lib/frameworks";
import { canAssignAccounts } from "../permissions";
import { servedProject } from "@/lib/projectIndex";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getStore } from "@/lib/store";
import { getBoardView } from "@/lib/boardWork";
import { isOpen } from "@/lib/boardLanes";
import { getIndexStamp, getRustFacet } from "@/lib/deviceData";
import { ProjectPage } from "@/components/project/ProjectPage";
import { LiveRefresh } from "@/components/ui/LiveRefresh";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const project = await (await getStore()).getProject((await params).id);
  return { title: project?.name ?? "Project" };
}

/*
  One project. The page reads what every tab needs to DECIDE what to show (the project, its board,
  whether a device has indexed it, whether it has a Rust workspace); each tab then reads its own
  list when it is opened, so opening the page costs the same however much a project holds.

  >>> The server never reads the project's folder. Size, tech, the directory map and the feature
  map are whatever a device last pushed (`phd index`); `stamp` says which device and when.
*/
export default async function ProjectDetail({ params }: Props) {
  const { id } = await params;
  const store = await getStore();
  const project = await store.getProject(id);
  if (!project) notFound();
  const [admin, boards, stamp, rust] = await Promise.all([canAssignAccounts(), store.listBoards(id), getIndexStamp(id), getRustFacet(id)]);
  const board = boards[0] ? await getBoardView(store, boards[0].id) : null;

  return (
    <div className="page">
      <LiveRefresh areas={["projects", "index"]} projectId={id} />
      <ProjectPage
        project={{ ...servedProject(project, admin), forgeCredentialId: admin ? project.forgeCredentialId : null }}
        canAssignAccounts={admin}
        board={board && { id: board.id, projectId: board.projectId, title: board.title, createdAt: board.createdAt, updatedAt: board.updatedAt, columns: board.columns, cards: board.cards }}
        openCards={board ? board.cards.filter((c) => isOpen(board.columns, c.columnId)).length : 0}
        index={stamp && { deviceName: stamp.deviceName, at: stamp.at, fileCount: stamp.fileCount }}
        hasRust={hasFramework(project.framework, "rust") || rust !== null}
      />
    </div>
  );
}
