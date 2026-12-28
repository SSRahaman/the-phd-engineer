import { caller, json, readJson, withBody, notWhole } from "@/lib/api";
import { getDocStore } from "@/lib/store";
import { SETTINGS } from "@/lib/store/collections";
import { getFileSettings, MAX_DAYS, saveFileSettings } from "@/lib/attachments";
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
    const body = await readJson<{ attachmentRetentionDays?: unknown; binRetentionDays?: unknown }>(req, { attachmentRetentionDays: 1, binRetentionDays: 1 });
    const wrong = notWhole("attachmentRetentionDays", body.attachmentRetentionDays, 0, MAX_DAYS) ?? notWhole("binRetentionDays", body.binRetentionDays, 0, MAX_DAYS);
    if (wrong) return wrong;
    const settings = await saveFileSettings(body);
    publish({ area: "settings", action: "update", projectId: null, entityId: "files", by: p.name });
    return json({ settings });
  });
}
