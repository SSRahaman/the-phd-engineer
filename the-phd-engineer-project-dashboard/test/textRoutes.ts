/** Every route that stores a text of the body, with a body that it accepts. `listForText.test.ts` and `tooLong.test.ts` go through them. */
import type { DataStore } from "../src/lib/store/types";

export type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
/** Method, route, id, a body that is accepted, and its fields that are texts. */
export type TextRoute = [method: "POST" | "PATCH" | "PUT", route: string, id: string, body: Record<string, unknown>, fields: string[]];

/** Calls the route like a page of the dashboard. */
export async function send(method: string, route: string, id: string, body: Record<string, unknown>): Promise<Response> {
  const handler = ((await import(`../src/app/api/${route}/route`)) as Record<string, Handler>)[method];
  const req = new Request(`http://localhost:4300/api/${route.replace(/\[\w+\]/, encodeURIComponent(id))}`, { method, headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) });
  return handler(req, { params: Promise.resolve({ id, code: id }) });
}

/** Makes a project with one of each, and says how to write to them. */
export async function textRoutes(store: DataStore): Promise<{ project: string; rows: TextRoute[] }> {
  const p = await store.createProject({ name: "Atlas", slug: "atlas" }), phone = await store.createProject({ name: "Phone", slug: "phone" });
  await store.updateProject(p.id, { framework: "frappe" });
  const board = (await store.listBoards(p.id))[0].id, lane = (await store.listColumns(board))[0].id;
  const card = await store.createCard({ columnId: lane, title: "A card" }), group = await store.createGroup({ name: "Shop" });
  const link = await store.addAppConnection({ projectId: p.id, appRef: "till", connectedId: phone.id, role: null, note: null });
  const step = await store.addSopStep({ projectId: p.id, text: "Read first" });
  const page = await store.createDoc({ projectId: p.id, kind: "dev", title: "A page", content: "Words", appRef: null });
  const note = await store.createNote({ projectId: p.id, title: "A note", content: "Words", format: "md" });
  const picture = await store.upsertAsset({ projectId: p.id, folder: "icons", name: "shop.png", key: "shop", contentType: "image/png", size: 1 });
  const folder = await store.createDriveFolder({ parentId: null, name: "Plans", color: null, addedBy: "you" });
  return { project: p.id, rows: [
    ["POST", "projects/[id]/memory", p.id, { content: "A fact" }, ["content", "author", "app"]],
    ["POST", "projects/[id]/log", p.id, { action: "Did it" }, ["action", "actor", "sessionId"]],
    ["POST", "projects/[id]/roadmap", p.id, { title: "Later" }, ["title", "detail", "app"]],
    ["POST", "projects/[id]/sop", p.id, { text: "Test it" }, ["dirRef", "skillRef", "app"]],   // `text` has its own words: lateEdits.test.ts
    ["POST", "projects/[id]/docs", p.id, { title: "A page", content: "Words" }, ["title", "content", "app"]],
    ["POST", "projects/[id]/notes", p.id, { title: "Another", content: "Words" }, ["title", "content", "header", "footer", "app"]],
    ["POST", "projects/[id]/cheatsheets", p.id, { library: "react", content: "Words" }, ["library", "content", "version"]],
    ["PUT", "projects/[id]/template", p.id, { before: "Begin", after: "End" }, ["before", "after", "app"]],
    ["POST", "projects/[id]/connections", p.id, { app: "shop", connectedId: phone.id }, ["app", "connectedId", "connectedApp", "role", "note"]],
    ["PATCH", "projects/[id]", p.id, { name: "Atlas" }, ["name", "rootPath", "description", "repoUrl", "forgeCredentialId", "githubUrl", "gitlabUrl", "homepage", "setupGuide", "aiPhilosophy", "uiPhilosophy", "brandColor", "frappeApp", "benchPath", "groupId", "groupRole", "groupAppRef"]],
    ["POST", "projects", "", { name: "New one" }, ["name", "rootPath", "repoUrl", "forgeCredentialId", "description", "benchPath", "frappeApp"]],
    ["POST", "projects/[id]/folders", p.id, { path: "plans" }, ["path"]],
    ["POST", "projects/[id]/icons", p.id, { scope: "module", key: "shop", assetId: picture.id }, ["key", "assetId"]],
    ["POST", "projects/[id]/logo", p.id, { assetId: null }, ["assetId"]],
    ["PATCH", "docs/[id]", page.id, { title: "A page" }, ["title", "content"]],
    ["PATCH", "sop/[id]", step.id, { text: "Read first" }, ["dirRef", "skillRef"]],
    ["PATCH", "connections/[id]", link.id, { role: "client" }, ["role", "note"]],
    ["POST", "groups", "", { name: "Product" }, ["name", "description"]],
    ["PATCH", "groups/[id]", group.id, { name: "Shop" }, ["name", "description"]],
    ["POST", "cards", "", { columnId: lane, title: "New" }, ["columnId", "boardId", "projectId", "lane", "title", "body", "app"]],
    ["PATCH", "cards/[id]", card.id, { title: "A card" }, ["title", "body", "app"]],
    ["PATCH", "cards/[id]", card.id, { toColumnId: lane, toPosition: 0 }, ["toColumnId", "note"]],
    ["POST", "cards/[id]/feedback", card.id, { note: "Please look" }, ["note", "toColumnId"]],
    ["PATCH", "notes/[id]", note.id, { title: "A note" }, ["title", "content", "header", "footer"]],
    ["POST", "boards", "", { title: "Board" }, ["title", "projectId"]],
    ["PATCH", "boards/[id]", board, { title: "Board" }, ["title"]],
    ["POST", "columns", "", { boardId: board, title: "Lane" }, ["boardId", "title", "color"]],
    ["PATCH", "columns/[id]", lane, { title: "Lane" }, ["title"]],
    ["POST", "abbreviations", "", { key: "api", value: "Interface" }, ["key", "value"]],
    ["POST", "drive/folder", "", { name: "More" }, ["name", "parentId", "color"]],
    ["PATCH", "drive/[id]", folder.id, { name: "Plans" }, ["name", "parentId", "color"]],
    ["POST", "drive/doc", "", { name: "one.md", content: "Words" }, ["name", "content", "parentId", "id"]],
    ["POST", "resources", "", { name: "Our server" }, ["name", "vendor"]],
  ] };
}
