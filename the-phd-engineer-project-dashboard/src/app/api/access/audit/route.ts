import { json, person } from "@/lib/api";
import { listAudit } from "@/lib/auth/audit";

/** The access audit trail, newest first (admin). */
export async function GET(req: Request) {
  const p = await person(req, "admin");
  if (p instanceof Response) return p;
  const limit = Number(new URL(req.url).searchParams.get("limit")) || 100;
  return json({ entries: await listAudit(limit) });
}
