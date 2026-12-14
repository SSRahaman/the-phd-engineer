import { caller, json } from "@/lib/api";
import { cloudStatus } from "@/lib/cloudStatus";
import { tell } from "@/lib/live";

/**
 * Repair what the app itself is allowed to repair — today, the bucket's folders — and return
 * the full check. Indexes, TTL policies and the bucket itself are the deploy script's job
 * (the running service has no admin rights, on purpose). Admin only.
 */
export async function POST(req: Request) {
  const p = await caller(req, "admin");
  if (p instanceof Response) return p;
  const status = await cloudStatus({ repair: true, req });
  tell({ by: "you", area: "settings", text: "checked the cloud setup" });
  return json(status);
}
