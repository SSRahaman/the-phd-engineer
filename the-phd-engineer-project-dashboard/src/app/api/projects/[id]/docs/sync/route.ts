import { contextSnapshot } from "@/lib/projectContext";
import { caller, doneBy, fail, json, readJson, withBody } from "@/lib/api";
import { getDocStore, getObjectStore, getStore } from "@/lib/store";
import { isStaleDoc, isTaken } from "@/lib/store/rows";
import { reportingDevice } from "@/lib/deviceData";
import { deviceRefusal, getDevice, listDevices } from "@/lib/devices";
import { publish } from "@/lib/live";
import { cut } from "@/lib/search/text";
import { deleted, digest, docPath, entry, fileId, imageKey, manifest, matchesImage, parseFile, pathTaken, removePage, reports } from "@/lib/docs/projectSync";

type Ctx = { params: Promise<{ id: string }> };
const validTime = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v)) && Date.parse(v) <= Date.now() + 60000;
const str = (v: unknown, size: number) => typeof v === "string" ? cut(v, size) : "";
const conflict = () => fail("The cloud copy changed or is newer. Review both copies before syncing.", 409);

export async function GET(req: Request, ctx: Ctx) {
  const who = await caller(req, "read");
  if (who instanceof Response) return who;
  const { id } = await ctx.params;
  const store = await getStore();
  const project = await store.getProjectInfo(id);
  if (!project) return fail("Project not found", 404);
  const q = new URL(req.url).searchParams;
  let registeredRoot: string | undefined;
  if (q.has("deviceId")) {
    const device = await reportingDevice(who, q.get("deviceId"),true);
    if ("error" in device) return fail(device.error, device.status);
    registeredRoot = (await getDevice(device.deviceId!))?.paths[id];
    if (!registeredRoot) return fail("Link the project on this device.",403);
  }
  const file = q.get("file");
  if (file) {
    if (!/^[\w.-]{1,160}$/.test(file)) return fail("Invalid page id");
    const doc = await store.getDoc(file);
    if (!doc || doc.projectId !== id || doc.appRef) return fail("Page not found", 404);
    if (q.has("version") && q.get("version") !== doc.updatedAt) return conflict();
    const info = parseFile(docPath(doc));
    if (!info) return fail("Unsupported documentation path");
    const buf = doc.imageHash ? await (await getObjectStore()).get(imageKey(id, doc.imageHash)) : Buffer.from(doc.content);
    if (!buf) return fail("File not found",404);
    return new Response(new Uint8Array(buf), { headers: { "Content-Type": info.mime || "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" } });
  }
  // >>> RULE: read the pages once, without their text, and hand them on. Firestore bills each one, and a check
  // with a second list and a second set of cards cost 11,000 reads on the largest project (#card1354). Their
  // text is 19 MB there, and all a check needs of it is the fingerprint stored with each page (#card1369).
  const pages = await store.listDocHashes(id);
  const summary = await manifest(id, pages);
  if (q.has("manifest") && !q.has("context")) return json(summary);
  const snap = await contextSnapshot(id, pages);
  if (!snap) return fail("Project not found",404);
  if (q.has("manifest")) return json({ ...summary, registeredRoot, contextVersion:snap.version,
    context:q.get("context") === snap.version ? undefined : snap.context });

  const [devices, history] = await Promise.all([listDevices(), (await getDocStore()).query(reports(id))]);
  const linked = devices.filter(d => d.paths?.[id]);
  const rows = linked.map(d => {
    const last = history.find(h => h.id === d.id && h.root === d.paths[id]);
    return { ...last, recent: !!last && Date.now()-Date.parse(String(last.checkedAt)) < 180000, manage: deviceRefusal(who, d) === null, offline: d.offline, hostname: d.hostname, name: d.name, id: d.id, root: d.paths[id],
      status: !last ? "No report" : last.status !== "Synced" ? last.status : last.version === summary.version && last.contextVersion === snap.version ? "Synced" : "Cloud changed" };
  });
  return json({ ...summary, contextVersion:snap.version, devices: rows, ref: project.ref });
}

async function reportDevice(req: Request, ctx: Ctx, save: boolean) {
  const who = await caller(req);
  if (who instanceof Response) return who;
  const { id } = await ctx.params;
  return withBody(async () => {
    const b = await readJson(req, "any");
    const device = await reportingDevice(who, b.deviceId, true);
    if ("error" in device) return fail(device.error, device.status);
    const deviceId = device.deviceId!;
    const root = (await getDevice(deviceId))?.paths[id];
    if (!root || b.root !== root) return fail("Link this checkout on this device with phd link.", 403);
    const store = await getStore();
    if (!await store.getProjectInfo(id)) return fail("Project not found",404);
    const docs = await getDocStore();
    if (!save) {
      const status = b.git !== true ? "Git required" : b.status === "Synced" ? "Synced" : b.status === "Pending" ? "Pending" : "Review needed";
      const report = { root, status, checkedAt: new Date().toISOString(), git: b.git === true, branch: str(b.branch, 220),
        commit: str(b.commit,64), localAt: validTime(b.localAt) ? b.localAt : null,
        contextAt: validTime(b.contextAt) ? b.contextAt : null, contextVersion:str(b.contextVersion,64),
        version: str(b.version,64), detail: str(b.detail,500), count: Number.isSafeInteger(b.count) ? b.count : 0 };
      await docs.set(reports(id), deviceId, report);
      publish({ area: "docs", action: "update", entityId: deviceId, projectId: id, by: device.deviceName ?? "Device" });
      return json({ok:true});
    }
    if (b.git !== true) return fail("Git is required for documentation sync.");
    const info = parseFile(b.path);
    if (!info || !validTime(b.mtime)) return fail("Check the file name, format and local clock.");
    const path = info.path, sourceTime = new Date(b.mtime).toISOString();
    const syncId = fileId(id, path);
    const oldId = b.id === null ? syncId : str(b.id,160);
    if (!/^[\w.-]{1,160}$/.test(oldId)) return fail("Invalid page id");
    const old = await store.getDoc(oldId);
    if (old) {
      if (old.projectId !== id || old.appRef || docPath(old) !== path || old.updatedAt !== b.base ||
          sourceTime <= (old.sourceTime || old.updatedAt)) return conflict();
    } else {
      if (b.base !== null || b.id !== null || b.remove) return conflict();
      if (await docs.get(deleted(id), syncId)) return fail("Deleted in the dashboard. Restore the page from the Bin or choose a new file name.",409);
      if (await pathTaken(id, path)) return conflict();
    }
    try {
      if (b.remove === true && old) {
        await removePage(old, old.updatedAt, doneBy(req));
        return json({removed:true});
      }
      if (typeof b.data !== "string") return fail("Missing file");
      const bytes = Buffer.from(b.data, "base64");
      if (digest(bytes) !== b.hash) return fail("File did not arrive intact");
      let content = "", imageHash: string | undefined;
      let title = path.split("/").at(-1)!;
      if (info.mime) {
        if (!matchesImage(bytes, info.mime)) return fail("Invalid screenshot format");
        imageHash = digest(bytes);
        await (await getObjectStore()).put(imageKey(id, imageHash), bytes, info.mime);
      } else {
        content = bytes.toString("utf8");
        if (content.length > 100000 || content.includes("\0") || !Buffer.from(content).equals(bytes))
          return fail("Use UTF-8 Markdown up to 100,000 characters per page.", 413);
        title = content.match(/^#\s+([^\r\n]+)/m)?.[1]?.trim() || old?.title || title.replace(/\.md$/i,"");
      }
      const fields = { title: cut(title, 200), content, syncPath: path, sourceTime, imageHash };
      const saved = old ? await store.updateDoc(old.id, fields, old.updatedAt) :
        await store.createDoc({ ...fields, kind: info.kind, projectId: id, syncId });
      if (!saved || entry(saved).hash !== b.hash) return conflict();
      return json(entry(saved),old ? 200 : 201);
    } catch (e) {
      if (isStaleDoc(e) || isTaken(e)) return conflict();
      throw e;
    }
  });
}

export const POST = (req: Request, ctx: Ctx) => reportDevice(req,ctx,false);
export const PUT = (req: Request, ctx: Ctx) => reportDevice(req,ctx,true);
