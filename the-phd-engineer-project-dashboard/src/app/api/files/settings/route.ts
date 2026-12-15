import { caller, json, readJson, withBody } from "@/lib/api";
import { getDocStore } from "@/lib/store";
import { SETTINGS } from "@/lib/store/collections";
import { getFileSettings, saveFileSettings } from "@/lib/attachments";
import { publish } from "@/lib/live";

/**
 * How long things are kept: `attachmentRetentionDays` (unused attachments) and
 * `binRetentionDays` (the bin). 0 = never remove automatically. Changing them needs admin.
 */
export async function GET(req: Request) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  const last = await (await getDocStore()).get<Record<string, unknown>>(SETTINGS, "housekeeping");
  return json({ settings: await getFileSettings(), lastRun: last ? { at: last.at, attachments: last.attachments, bin: last.bin, skills: last.skills ?? null } : null });
}

export async function PUT(req: Request) {
  const p = await caller(req, "admin");
  if (p instanceof Response) return p;
  return withBody(async () => {
    const settings = await saveFileSettings(await readJson(req));
    publish({ area: "settings", action: "update", projectId: null, entityId: "files", by: p.name });
    return json({ settings });
  });
}
