import { caller, fail, json, readJson, withBody } from "@/lib/api";
import { publish } from "@/lib/live";
import { listDevices, registerDevice } from "@/lib/devices";

/**
 * The machines that run the device agent.
 * POST registers (or refreshes) the CALLING machine — `phd login` does it once, every later
 * `phd` run refreshes the name / version. GET lists them for the Devices page.
 */
export async function GET(req: Request) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  return json({ devices: await listDevices() });
}

export async function POST(req: Request) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  return withBody(async () => {
    const body = await readJson(req, "any");
    const d = await registerDevice(body, p);
    if ("error" in d) return fail(d.error, d.status);
    publish({ area: "devices", action: "update", projectId: null, entityId: d.id, by: d.name });
    return json(d);
  });
}
