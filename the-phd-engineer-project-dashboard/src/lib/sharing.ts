import "server-only";
import { z } from "zod";
import { getDocStore, getObjectStore, getStore } from "./store";
import { SHARES } from "./store/collections";
import { docsFor, documentationZip, screenshotResponse, mapUploads, uploadResponse } from "./docs/download";
import { rewriteScreenshots } from "./docs/images";
import { pagePath, screenshotPath } from "./docs/pageTree";
import { fileHeaders } from "./contentType";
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
  const project = await store.getProject(g.targetId);
  if (!project) return null;
  if (g.type === "project") return project.name;
  const docs = await docsFor(g.targetId, g.app, g.audience, g.pageId);
  if (!docs.length) return null;
  return g.pageId ? docs[0].title : (g.audience === "all" ? "All" : g.audience === "dev" ? "Developer" : "User") + " documentation";
}

const missing = () => fail("This item is unavailable for this account.", 404);
export async function readShared(email: string, q: URLSearchParams) {
  const access = await getDocStore();
  const id = q.get("id");
  if (!id) {
    const grants = await access.query<Grant>(SHARES, { where: [["email","==",email]] });
    return json({ email, items: grants.filter(g => g.email === email).map(g => ({ id: g.id, type: g.type, title: g.title })) });
  }
  if (!grantId.safeParse(id).success) return missing();
  // Resolve the live permission on every request, including nested file reads and ZIP downloads.
  const g = await access.get<Grant>(SHARES, id);
  if (!g || g.email !== email) return missing();
  const store = await getStore();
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
    if (file) {
      if (node.kind !== "file" || node.objectKey !== "drive/" + node.id) return missing();
      const bytes = await getObjectStore().get(node.objectKey);
      if (!bytes) return missing();
      return new Response(new Uint8Array(bytes), { headers: fileHeaders(node.contentType, { name: node.name, cache: "private, no-store" }) });
    }
    if (node.kind !== "folder") return missing();
    const children = (await store.listDrive(node.id)).filter(n => n.parentId === node.id);
    return json({ email, type: g.type, title: path[0].name, path: path.map(({id,name}) => ({ id, name })),
      nodes: children.map(({id,name,kind,size}) => ({ id, name, kind, size })) });
  }

  const project = await store.getProject(g.targetId);
  if (!project) return missing();
  if (g.type === "docs") {
    const docs = await docsFor(project.id, g.app, g.audience, g.pageId);
    if (!docs.length) return missing();
    if (zip) return documentationZip(docs);
    if (file?.startsWith("upload-")) return uploadResponse(docs,file.slice(7));
    const images = docs.filter(d => d.imageHash);
    if (file) {
      const image = images.find(d => d.id === file);
      return image ? screenshotResponse(image) : missing();
    }
    const url = (image: {id: string}) => "/api/shared?id=" + id + "&file=" + encodeURIComponent(image.id);
    return json({ email, type: g.type, title: g.pageId ? docs[0].title : g.title, download: g.download,
      // >>> RESTRICTION: a one-page link does not show which folder the page or its pictures came from.
      // A folder can carry the name of an app or a customer, and the owner chose one page to share. Only
      // a ZIP the owner allowed keeps the folders: the links between a page and its pictures need them.
      images: images.map(d => ({ name: g.pageId ? d.title : screenshotPath(d.syncPath), url: url(d) })),
      pages: docs.filter(d => !d.imageHash).map(d => ({
        id: d.id, title: d.title, path: g.pageId ? null : pagePath(d.syncPath), kind: d.kind, updatedAt: d.updatedAt, content: mapUploads(rewriteScreenshots(d, images, url), file => url({id: "upload-" + file})),
      })) });
  }
  if (g.type !== "project" || file) return missing();
  // Allow-list fields. A project view never includes prompts, docs, sessions,
  // private card bodies, credentials, checkout paths or Drive files.
  const boards = [];
  for (const b of await store.listBoards(project.id)) {
    const board = await store.getBoard(b.id);
    if (board?.projectId !== project.id) continue;
    boards.push({ title: board.title, columns: board.columns.map(c => ({
      title: c.title, cards: board.cards.filter(card => card.columnId === c.id).map(card => card.title),
    })) });
  }
  return json({ email, type: g.type, title: project.name, description: project.description, boards });
}
