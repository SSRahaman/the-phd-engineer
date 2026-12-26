import type { Metadata } from "next";
import Link from "next/link";
import { getStore } from "@/lib/store";
import { packagedVersion } from "@/lib/agentDownload";
import { agentUpdateAvailable } from "@/lib/agentInstall";
import { listDevices } from "@/lib/devices";
import { listSessions } from "@/lib/claude/sessions";
import { plural } from "@/lib/fmt";
import { DeviceRow } from "@/components/devices/DeviceRow";
import { EmptyState } from "@/components/ui/EmptyState";
import { LiveRefresh } from "@/components/ui/LiveRefresh";
import { PageHeader } from "@/components/ui/PageHeader";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Devices" };

/*
  Every machine that runs the agent, most recently seen first.

  >>> THREE reads whatever the number of devices: the devices, the projects (for the names of the
  folders they linked) and the newest sessions, counted per device here. A count per device would
  be a read per row.
*/
const SESSION_WINDOW = 500;

export default async function DevicesPage() {
  const [devices, projects, sessions, available] = await Promise.all([
    listDevices(),
    (await getStore()).listProjects(),
    listSessions({ limit: SESSION_WINDOW }).catch(() => null),   // the devices are still worth showing
    packagedVersion(),
  ]);
  const nameOf = new Map(projects.map((p) => [p.id, p.name]));
  const count = new Map<string, number>();
  for (const s of sessions ?? []) {
    for (const id of new Set([...(s.devices ?? []), ...(s.deviceId ? [s.deviceId] : [])])) count.set(id, (count.get(id) ?? 0) + 1);
  }

  return (
    <div className="page">
      <LiveRefresh areas={["devices", "claude", "projects"]} />
      <PageHeader title="Devices" meta={devices.length > 0 ? plural(devices.length, "device") : undefined}
        actions={devices.length > 0 && <Link className="btn" href="/connect">Connect a device</Link>} />
      {devices.length === 0 ? (
        <div className="panel">
          <EmptyState title="No device has connected yet." body="A device is a computer that runs the agent and syncs its Claude Code sessions."
            action={<Link className="btn btn-primary" href="/connect">Connect a device</Link>} />
        </div>
      ) : (
        <ul className="list card">
          {devices.map((d) => (
            <DeviceRow key={d.id} device={{
              update: agentUpdateAvailable(d.agentVersion, available) ? available : null,
              id: d.id, offline: d.offline, name: d.name, hostname: d.hostname, platform: d.platform, agentVersion: d.agentVersion, backgroundSync: d.backgroundSync, lastSeenAt: d.lastSeenAt,
              // whose it is: DeviceRow offers Rename / Remove only to its owner or a workspace owner (canManage.ts)
              userId: d.userId,
              sessions: sessions && (count.get(d.id) ?? 0),
              folders: Object.entries(d.paths)
                .filter(([projectId]) => nameOf.has(projectId))
                .map(([projectId, path]) => ({ projectId, projectName: nameOf.get(projectId) ?? "", path }))
                .sort((a, b) => a.projectName.localeCompare(b.projectName)),
            }} />
          ))}
        </ul>
      )}
    </div>
  );
}
