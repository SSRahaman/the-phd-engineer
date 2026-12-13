import { listPorts } from "@/lib/system/ports";
import { json } from "@/lib/api";

/** Every LISTENING localhost port, each classified system-protected or user-hosted. Read-only. */
export async function GET() {
  return json({ ports: await listPorts() });
}
