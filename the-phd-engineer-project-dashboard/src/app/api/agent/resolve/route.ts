import { caller, json, readJson, withBody } from "@/lib/api";
import { resolveProject, touchDevice } from "@/lib/devices";

/**
 * Which project is this working directory? `{ cwd, deviceId?, remoteUrl? }`
 * → `{ project: { id, ref, name, framework, frappeApp } | null, via: "link" | "remote" | "path" | null }`
 * A POST that only reads — a read-only token may call it (see READ_POSTS in lib/auth/policy.ts).
 */
export async function POST(req: Request) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  return withBody(async () => {
    const body = await readJson<{ cwd?: unknown; deviceId?: unknown; remoteUrl?: unknown }>(req, "any");
    if (typeof body.deviceId === "string") touchDevice(body.deviceId);
    const hit = await resolveProject(body);
    if (!hit) return json({ project: null, via: null });
    const { id, ref, name, framework, frappeApp } = hit.project;
    return json({ project: { id, ref, name, framework, frappeApp }, via: hit.via });
  });
}
