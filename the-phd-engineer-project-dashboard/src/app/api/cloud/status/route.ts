import { caller, json } from "@/lib/api";
import { cloudStatus } from "@/lib/cloudStatus";

/** Is this deployment wired up? Every check is performed, not read from configuration. Admin only. */
export async function GET(req: Request) {
  const p = await caller(req, "admin");
  if (p instanceof Response) return p;
  return json(await cloudStatus({ req }), 200);
}
