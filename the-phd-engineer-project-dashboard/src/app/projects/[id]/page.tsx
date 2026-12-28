import { hasFramework } from "@/lib/frameworks";
import { canAssignAccounts } from "../permissions";
import { servedProject } from "@/lib/projectIndex";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getStore } from "@/lib/store";
import { getIndexStamp, getRustFacet } from "@/lib/deviceData";
import { ProjectPage } from "@/components/project/ProjectPage";
import { LiveRefresh } from "@/components/ui/LiveRefresh";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

// The tab title and the page both need the project. It is read once.
const readProject = cache(async (id: string) => (await getStore()).getProject(id));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const project = await readProject((await params).id);
  return { title: project?.name ?? "Project" };
}

/*
  One project. The page reads what every tab needs to DECIDE what to show (the project, its board,
  whether a device has indexed it, whether it has a Rust workspace); each tab then reads its own
  list when it is opened, so apart from its board, opening the page costs the same however much a project holds.

  >>> The server never reads the project's folder. Size, tech, the directory map and the feature
  map are whatever a device last pushed (`phd index`); `stamp` says which device and when.
*/
export default async function ProjectDetail({ params }: Props) {
  const { id } = await params;
  const store = await getStore();
  const [project, admin, board, stamp, rust] = await Promise.all([
    readProject(id), canAssignAccounts(),
    store.listBoards(id).then((boards) => (boards[0] ? store.getBoardInfo(boards[0].id) : null)),
    getIndexStamp(id), getRustFacet(id),
  ]);
  if (!project) notFound();

  return (
    <div className="page">
      <LiveRefresh areas={["projects", "index"]} projectId={id} />
      <ProjectPage
        project={{ ...servedProject(project, admin), forgeCredentialId: admin ? project.forgeCredentialId : null, appAccounts: admin ? project.appAccounts : {} }}
        canAssignAccounts={admin}
        board={board}
        index={stamp && { deviceName: stamp.deviceName, at: stamp.at, fileCount: stamp.fileCount, leftOut: stamp.leftOut }}
        hasRust={hasFramework(project.framework, "rust") || rust !== null}
      />
    </div>
  );
}
