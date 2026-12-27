import "server-only";
import { z } from "zod";
import { getDocStore, getObjectStore, getStore } from "./store";
import { SHARES } from "./store/collections";
import { docsFor, documentationZip, selected, screenshotResponse, mapUploads, uploadResponse, withText } from "./docs/download";
import type { Doc } from "./store/types";
import { rewriteScreenshots } from "./docs/images";
import { pagePath, screenshotPath } from "./docs/pageTree";
import { fileHeaders } from "./contentType";
import { readDriveFile } from "./storeFile";
import { fail, json } from "./api";
import { authRequired } from "./runtime";
import { providerConfigured } from "./auth/providers";
import { methodSwitchedOff } from "./auth/signInSettings";

const item = z.string().regex(/^(?!__.*__$)[\w-]{1,160}$/);
export const grantId = z.string().regex(/^[a-f0-9]{32}$/);
export const grantInput = z.strictObject({
  type: z.enum(["docs","project","folder"]),
  targetId: item,
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  audience: z.enum(["dev","user","all"]).default("all"),
  app: z.string().trim().min(1).max(160).nullable().default(null),
  pageId: item.nullable().default(null),
  download: z.boolean().default(false),
}).refine(g => g.type === "docs" || (!g.app && !g.pageId && !g.download && g.audience === "all"));

type Selection = z.infer<typeof grantInput>;
export type Grant = Selection & { title: string; createdAt: string };
export const googleEnabled = async () => authRequired() && providerConfigured("google") && !await methodSwitchedOff("google");

export async function grantTitle(g: Selection) {
  const store = await getStore();
  if (g.type === "folder") {
    const folder = await store.getDriveNode(g.targetId);
    return folder?.kind === "folder" ? folder.name : null;
  }
  const project = await store.getProjectInfo(g.targetId);
  if (!project) return null;
  if (g.type === "project") return project.name;
  const docs = await docsFor(g.targetId, g.app, g.audience, g.pageId);
  if (!docs.length) return null;
  return g.pageId ? docs[0].title : (g.audience === "all" ? "All" : g.audience === "dev" ? "Developer" : "User") + " documentation";
}

const missing = () => fail("This item is unavailable for this account.", 404);
/** Is the thing there that this grant names, and this page of it? One row, and a second one for the page. The answer must not cost a list (#card1354). */
async function stillThere(g: Grant, page: string | null): Promise<boolean> {
  const store = await getStore();
  if (g.type === "folder") return (await store.getDriveNode(g.targetId))?.kind === "folder";
  if (!await store.getProjectInfo(g.targetId)) return false;
  const doc = page ? await store.getDoc(page) : null;
  return !page || (!!doc && selected(doc, g.targetId, g.app, g.audience));
}
/** The store answers in the order of random ids, so a new item could stand anywhere in a guest's list. */
const byTitle = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
export async function readShared(email: string, q: URLSearchParams) {
  const access = await getDocStore();
  const id = q.get("id");
  if (!id) {
    const grants = await access.query<Grant>(SHARES, { where: [["email","==",email]] });
    const mine = grants.filter(g => g.email === email).sort((a, b) => byTitle.compare(a.title, b.title) || a.createdAt.localeCompare(b.createdAt));
    // >>> RULE: only what is there. A folder that was deleted for good stood in this list for ever, and opening it told the guest to
    // check the account (#card1664). What comes back from the Bin is here again, so its grant is not removed.
    const there = await Promise.all(mine.map(g => stillThere(g, g.pageId)));
    return json({ email, items: mine.filter((_, i) => there[i]).map(g => ({ id: g.id, type: g.type, title: g.title })) });
  }
  if (!grantId.safeParse(id).success) return missing();
  // Resolve the live permission on every request, including nested file reads and ZIP downloads.
  const g = await access.get<Grant>(SHARES, id);
  if (!g || g.email !== email) return missing();
  const store = await getStore();
  // An open page asks this each minute: is what it shows still shared?
  const check = q.has("check"), stillShared = () => new Response(null, { status: 204 });
  const file = q.get("file");
  const folder = q.get("folder");
  const zip = q.has("zip");
  if (zip && (g.type !== "docs" || !g.download)) return missing();
  if (folder && g.type !== "folder") return missing();

  if (g.type === "folder") {
    const nodeId = file || folder || g.targetId;
    if (!item.safeParse(nodeId).success) return missing();
    const chain = await store.drivePath(nodeId);
    const start = chain.findIndex(n => n.id === g.targetId && n.kind === "folder");
    if (start < 0) return missing();
    const path = chain.slice(start);
    if (new Set(path.map(n => n.id)).size !== path.length || path.slice(0,-1).some(n => n.kind !== "folder")) return missing();
    const node = path.at(-1)!;
    if (node.id !== nodeId) return missing();
    if (check) return stillShared();
    if (file) {
      // A key of the Drive and of nothing else. Not `drive/{id of the file}`: each version has a key of its own (#card1581).
      if (node.kind !== "file") return missing();
      const now = await readDriveFile(node, async (key) => (/^drive\/[\w-]+$/.test(key) ? getObjectStore().get(key) : null));
      if (!now) return missing();
      return new Response(new Uint8Array(now.got), { headers: fileHeaders(now.file.contentType, { name: now.file.name, cache: "private, no-store" }) });
    }
    if (node.kind !== "folder") return missing();
    const children = (await store.listDrive(node.id)).filter(n => n.parentId === node.id);
    return json({ email, type: g.type, title: path[0].name, path: path.map(({id,name}) => ({ id, name })),
      nodes: children.map(({id,name,kind,size}) => ({ id, name, kind, size })) });
  }

  if (check) return await stillThere(g, g.type === "docs" ? g.pageId || q.get("page") : null) ? stillShared() : missing();
  const project = await store.getProjectInfo(g.targetId);
  if (!project) return missing();
  if (g.type === "docs") {
    const docs = await docsFor(project.id, g.app, g.audience, g.pageId);
    if (!docs.length) return missing();
    if (zip) return documentationZip(await withText(docs));
    const images = docs.filter(d => d.imageHash), pages = docs.filter(d => !d.imageHash);
    // One page by its id. It is looked for in what this grant holds now, never in the project.
    const pageId = q.get("page");
    const page = pages.find(d => d.id === pageId);
    if (pageId !== null && !page) return missing();
    if (file?.startsWith("upload-")) return uploadResponse(await withText(page ? [page] : pages),file.slice(7));
    if (file) {
      const image = images.find(d => d.id === file);
      return image ? screenshotResponse(image) : missing();
    }
    const url = (image: {id: string}) => "/api/shared?id=" + id + "&file=" + encodeURIComponent(image.id);
    // The page is named only in the answer for one page: a tab from before this version refuses such an address.
    const text = (d: Doc) => mapUploads(rewriteScreenshots(d, images, url), upload => "/api/shared?id=" + id + (page ? "&page=" + d.id : "") + "&file=upload-" + upload);
    if (page) {
      const [doc] = await withText([page]);
      return doc ? json({ title: doc.title, updatedAt: doc.updatedAt, content: text(doc) }) : missing();
    }
    // >>> RULE: with `list` the answer holds no text: a thousand pages are 19 MB. A tab from before
    // 22 Dec 2026 asks without it and reads the text here.
    const texts = q.has("list") ? null : new Map((await withText(pages)).map(d => [d.id, text(d)]));
    return json({ email, type: g.type, title: g.pageId ? docs[0].title : g.title, download: g.download,
      // >>> RESTRICTION: a one-page link does not show which folder the page or its pictures came from.
      // A folder can carry the name of an app or a customer, and the owner chose one page to share. Only
      // a ZIP the owner allowed keeps the folders: the links between a page and its pictures need them.
      images: images.map(d => ({ name: g.pageId ? d.title : screenshotPath(d.syncPath), url: url(d) })),
      pages: pages.map(d => ({
        id: d.id, title: d.title, path: g.pageId ? null : pagePath(d.syncPath), kind: d.kind, updatedAt: d.updatedAt,
        ...(texts && { content: texts.get(d.id) ?? "" }),
      })) });
  }
  if (g.type !== "project" || file) return missing();
  // Allow-list fields. A project view never includes prompts, docs, sessions,
  // private card bodies, credentials, checkout paths or Drive files.
  const boards = [];
  for (const b of await store.listBoards(project.id)) {
    const board = await store.getBoardInfo(b.id);
    if (board?.projectId !== project.id) continue;
    boards.push({ title: board.title, columns: board.columns.map(c => ({
      title: c.title, cards: board.cards.filter(card => card.columnId === c.id).map(card => card.title),
    })) });
  }
  return json({ email, type: g.type, title: project.name, description: project.description, boards });
}
