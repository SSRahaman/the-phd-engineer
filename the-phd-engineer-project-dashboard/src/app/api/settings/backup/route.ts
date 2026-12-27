import { fail, person } from "@/lib/api";
import { audit } from "@/lib/auth/audit";
import { clientIp, fromOurPages } from "@/lib/auth/http";
import { backupsFull, downloadBackup } from "@/lib/backup/download";
import { humanBytes } from "@/lib/fmt";
import { publicOrigin } from "@/lib/runtime";
import { getDocStore, getObjectStore, getStore } from "@/lib/store";

/*
  The whole workspace as one file, for the owner (#card1351). GET asks whether a download may start, POST is
  the download.

  >>> WHY two requests: the browser itself sends the POST, as a form, so the file goes straight to the disk
  and never through the page's memory. A refusal would then replace the page with a line of JSON, so the
  page asks before.
  >>> RULE: the download is no GET. A link or a picture on any website can start a GET with the owner's
  cookie, and each download reads everything once, which is billed.
*/

const full = () => (backupsFull()
  ? fail("Two backup downloads are running already. Wait until one has finished, or stop one in your browser's list of downloads. One that stands still ends after five minutes", 429)
  : null);

export async function GET(req: Request) {
  const actor = await person(req, "admin");
  if (actor instanceof Response) return actor;
  return full() ?? Response.json({ ok: true }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: Request) {
  const actor = await person(req, "admin");
  if (actor instanceof Response) return actor;
  if (!fromOurPages(req)) return fail("Cross-site request refused.", 403);
  const [store, docs] = await Promise.all([getStore(), getDocStore()]);
  // >>> RULE: nothing is waited for between this and the start. Requests of the same moment would all be let in.
  const refused = full();
  if (refused) return refused;
  const say = (event: string, detail?: string) => audit(event, { actor: actor.name, userId: actor.userId, detail, ip: clientIp(req) });
  say("backup.download");
  const body = downloadBackup({ store, docs, objects: getObjectStore(), dashboard: publicOrigin(req) }, (end) => {
    if (end.ok) return say("backup.done", humanBytes(end.bytes));
    console.error("[backup] broke off after", humanBytes(end.bytes), "-", end.why);
    say("backup.broken", end.why);
  });
  return new Response(body, {
    headers: {
      "Content-Type": "application/gzip",
      "Content-Disposition": `attachment; filename="phd-backup-${new Date().toISOString().slice(0, 10)}.tar.gz"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
