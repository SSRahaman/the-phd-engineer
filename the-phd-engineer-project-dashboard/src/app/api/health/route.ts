import { getStore } from "@/lib/store";
import { publicConfig } from "@/lib/config";
import { json, fail } from "@/lib/api";

/** Liveness + backend info — the skill/MCP call this to confirm the dashboard is reachable. */
export async function GET() {
  try {
    const store = await getStore();
    await store.ping();
    return json({ ok: true, ...publicConfig() });
  } catch (e) {
    return fail(`store unreachable: ${(e as Error).message}`, 503);
  }
}
