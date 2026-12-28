import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "phd-reader-"));
Object.assign(process.env, {
  PHD_MODE: "local", PHD_AUTH: "required", PHD_DB_BACKEND: "memory",
  PHD_SECRET: "isolated-sharing-test", PHD_OBJECTS_BACKEND: "fs", PHD_DATA_DIR: home,
  GOOGLE_OAUTH_CLIENT_ID: "test-id", GOOGLE_OAUTH_CLIENT_SECRET: "test-only",
});
delete process.env.PHD_IDENTITY;
const { getStore, getObjectStore, resetStores } = await import("../src/lib/store");
const { digest, imageKey } = await import("../src/lib/docs/projectSync");
const { signPrincipal, PRINCIPAL_HEADER, localPrincipal } = await import("../src/lib/auth/principal");
const { listZip, readZipEntry } = await import("../src/lib/skills/zip");
const { inflateRaw } = await import("../src/lib/skills/zipNode");
const { viewerCookie } = await import("../src/lib/auth/viewer");
const { listUsers } = await import("../src/lib/auth/users");
const { isPublicPath } = await import("../src/lib/auth/policy");
const admin = await import("../src/app/api/shares/route");
const shared = await import("../src/app/api/shared/route");
const exportRoute = await import("../src/app/api/projects/[id]/docs/download/route");
const google = await import("../src/app/api/auth/[provider]/callback/route");
const start = await import("../src/app/api/auth/[provider]/start/route");
after(() => { resetStores(); rmSync(home, { force: true, recursive: true }); });
const base = "https://example.test";
const reader = "reader@example.com";
const owner = signPrincipal({ ...localPrincipal(), kind: "user", userId: "owner" });
function request(body?: object, id?: string, signed = owner) {
  return new Request(base + "/api/shares" + (id ? "?id=" + id : ""), {
    method: id ? "DELETE" : body ? "POST" : "GET",
    headers: { [PRINCIPAL_HEADER]: signed, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
  });
}
async function grant(type: string, targetId: string, extras = {}) {
  const res = await admin.POST(request({ email: reader.toUpperCase(), type, targetId, ...extras }));
  assert.equal(res.status, 201);
  return (await res.json()).id as string;
}
function view(query: string, email = reader) {
  const cookie = viewerCookie(new Request(base), email).split(";")[0];
  return shared.GET(new Request(base + "/api/shared?id=" + query, {headers: {cookie}}));
}
test("only a workspace owner can grant and list access, guests cannot use workspace endpoints", async () => {
  assert.ok(isPublicPath("/shared") && isPublicPath("/api/shared"));
  for (const path of ["/api/shared/other", "/api/shares", "/api/projects", "/api/drive"]) assert.equal(isPublicPath(path), false);
  for (const signed of [signPrincipal({...localPrincipal(), kind:"token",tokenId:"key"}),
    signPrincipal({...localPrincipal(), kind:"user",userId:"member",role:"member",scopes:["read","write"]})]) {
    assert.equal((await admin.GET(request(undefined,undefined,signed))).status,403);
    assert.equal((await admin.POST(request({},undefined,signed))).status,403);
    assert.equal((await admin.DELETE(request(undefined,"a".repeat(32),signed))).status,403);
  }
  assert.equal((await shared.GET(new Request(base + "/api/shared"))).status,401);
  const cookie = viewerCookie(new Request(base),reader).split(";")[0];
  assert.equal((await shared.GET(new Request(base + "/api/shared",{headers:{cookie:cookie+"X"}}))).status,401);
  assert.equal((await admin.GET(new Request(base+"/api/shares",{headers:{cookie}}))).status,401);
  assert.equal((await admin.POST(request({email:"bad",type:"folder",targetId:"x"}))).status,400);
});

test("Google callback verifies email and creates only the scoped viewer cookie", async () => {
  const ctx = { params: Promise.resolve({provider:"google"}) };
  const old = globalThis.fetch;
  try {
    for (const verified of [false,true]) {
      globalThis.fetch = async input => Response.json(String(input).includes("/token") ? {access_token:"fixture"} :
        {email:reader,email_verified:verified,sub:"example"});
      const init = await start.GET(new Request(base + "/api/auth/google/start?next=/shared"),ctx);
      const cookie = init.headers.get("set-cookie")!.split(";")[0];
      const state = new URL(init.headers.get("location")!).searchParams.get("state");
      const result = await google.GET(new Request(base+"/api/auth/google/callback?code=sample&state="+state,{headers:{cookie}}),ctx);
      const cookies = result.headers.getSetCookie();
      assert.equal(cookies.some(c=>c.startsWith("phd_viewer=") && c.includes("HttpOnly") && c.includes("Path=/api/shared")), verified);
      assert.ok(cookies.every(c=>c.startsWith("phd_viewer=") || c.startsWith("phd_oauth=")));
      assert.equal((await listUsers()).length,0);
    }
  } finally { globalThis.fetch=old; }
});

test("every address of the Guest Portal signs in a guest, never a member", async () => {
  const ctx = { params: Promise.resolve({provider:"google"}) };
  const old = globalThis.fetch, allowed = process.env.PHD_ALLOWED_EMAILS;
  // An address the workspace would accept as a member: the return path alone has to decide.
  process.env.PHD_ALLOWED_EMAILS = reader;
  globalThis.fetch = async input => Response.json(String(input).includes("/token") ? {access_token:"fixture"} : {email:reader,email_verified:true,sub:"example"});
  try {
    const link = "/shared?id="+"a".repeat(32);
    for (const next of ["/shared", link, link+"&page=page_1-x", link+"&page=", link+"&page=a%20b&other=1", link+"&page=p#steps"]) {
      const init = await start.GET(new Request(base+"/api/auth/google/start?next="+encodeURIComponent(next)),ctx);
      const cookie = init.headers.get("set-cookie")!.split(";")[0];
      const state = new URL(init.headers.get("location")!).searchParams.get("state");
      const result = await google.GET(new Request(base+"/api/auth/google/callback?code=sample&state="+state,{headers:{cookie}}),ctx);
      assert.equal(new URL(result.headers.get("location")!).href, base+next, next);
      const cookies = result.headers.getSetCookie();
      assert.ok(cookies.some(c=>c.startsWith("phd_viewer=")), next);
      assert.ok(cookies.every(c=>c.startsWith("phd_viewer=") || c.startsWith("phd_oauth=")), next);
      assert.equal((await listUsers()).length,0);
    }
  } finally { globalThis.fetch = old; if (allowed === undefined) delete process.env.PHD_ALLOWED_EMAILS; else process.env.PHD_ALLOWED_EMAILS = allowed; }
});

test("a guest's list leaves out what is in the Bin, and shows it again after a restore (#card1664)", async () => {
  const store = await getStore(), someone = "list@example.com", p = await store.createProject({ name: "Harbour", slug: "harbour" });
  const [page] = await Promise.all(["Prices", "Tides"].map((title) => store.createDoc({ projectId: p.id, title, kind: "user", content: "x" }))), folder = await store.createDriveFolder({ parentId: null, name: "Plans" });
  for (const g of [{ type: "folder", targetId: folder.id }, { type: "docs", targetId: p.id, pageId: page.id }, { type: "docs", targetId: p.id }, { type: "project", targetId: p.id }]) assert.equal((await admin.POST(request({ email: someone, ...g }))).status, 201);
  const cookie = viewerCookie(new Request(base), someone).split(";")[0];
  const list = async () => {
    const { items } = await (await shared.GET(new Request(base + "/api/shared", { headers: { cookie } }))).json() as { items: { id: string; title: string }[] };
    for (const { id, title } of items) for (const more of ["", "&check=1"]) assert.ok((await view(id + more, someone)).ok, `${title} opens`);
    return items.map((i) => i.title).join(", ");
  };
  const all = "All documentation, Harbour, Plans, Prices";
  assert.equal(await list(), all);
  for (const { id, remove, left } of [
    { id: folder.id, remove: () => store.deleteDriveNode(folder.id), left: "All documentation, Harbour, Prices" },
    { id: page.id, remove: () => store.deleteDoc(page.id), left: "All documentation, Harbour, Plans" },
    { id: p.id, remove: () => store.deleteProject(p.id), left: "Plans" },
  ]) {
    await remove();
    assert.equal(await list(), left);
    await store.restoreTrash((await store.listTrash()).find((e) => e.entityId === id)!.id);
    assert.equal(await list(), all);
  }
});

test("documentation grants isolate audiences, apps, individual pages, screenshots, ZIP and revocation", async () => {
  const store = await getStore();
  const p = await store.createProject({name:"Book",slug:"book"});
  const create = (title:string,kind:"user"|"dev",content:string,extra={}) => store.createDoc({projectId:p.id,title,kind,content,...extra});
  const gif = Buffer.from("GIF89asample");
  const sha = digest(gif);
  await getObjectStore().put(imageKey(p.id,sha),gif,"image/gif");
  const image = await create("Panel","user","",{syncPath:"user documentation/screen shots/ok.gif",imageHash:sha});
  const hidden = await create("Other shot","user","",{syncPath:"user documentation/screen shots/sales/other.gif",imageHash:sha});
  const page = await create("Quick start","user","# Start\n![Panel](../screen%20shots/ok.gif)",{syncPath:"user documentation/start/here.md"});
  await create("Other page","user","OTHER");
  const dev = await create("Internal","dev","INTERNAL");
  await create("App only","user","APP SECRET",{appRef:"private"});
  const full = await grant("docs",p.id,{audience:"user"});
  const single = await grant("docs",p.id,{audience:"user",pageId:page.id,download:true});
  const blocked = await admin.POST(request({email:reader,type:"docs",targetId:p.id,audience:"user",pageId:dev.id}));
  assert.equal(blocked.status,404);
  assert.equal((await view(single,"another@example.com")).status,404);
  assert.equal((await view(single+"&file="+image.id,"another@example.com")).status,404);
  assert.equal((await view(full+"&zip=1")).status,404);
  assert.doesNotMatch(await (await view(full)).text(),/INTERNAL|APP SECRET/);
  const data = await (await view(single)).json();
  assert.equal(data.pages.length,1);
  // Folders are for a reader who was given a set of pages. One page does not say where it is kept.
  const { pages, images } = await (await view(full)).json();
  assert.deepEqual(images.map((i:{name:string}) => i.name).sort(),["ok.gif","sales/other.gif"]);
  assert.equal(data.images[0].name,"Panel");
  assert.deepEqual(Object.fromEntries(pages.map((d:{title:string;path:string|null}) => [d.title,d.path])),{"Quick start":"start/here.md","Other page":null});
  assert.equal(data.pages[0].path,null);
  assert.equal(data.images.length,1);
  // A guest's tab that was open before the text had a request of its own still gets it with the list.
  assert.match(data.pages[0].content,/\/api\/shared\?id=/);
  assert.equal((await view(single+"&file="+hidden.id)).status,404);
  assert.equal((await view(single+"&file="+image.id)).status,200);
  const res = await view(single+"&zip=1");
  assert.match(res.headers.get("content-type")!,/application\/zip/);
  const zip = new Uint8Array(await res.arrayBuffer());
  const entries = listZip(zip,{maxEntries:10});
  assert.deepEqual(entries.map(e=>e.name),["phd documentation/user documentation/start/here.md","phd documentation/user documentation/screen shots/ok.gif"]);
  assert.deepEqual(Buffer.from(readZipEntry(zip,entries[1],inflateRaw)),gif);
  const ctx = {params:Promise.resolve({id:p.id})};
  assert.equal((await exportRoute.GET(new Request(base),ctx)).status,401);
  const all = await exportRoute.GET(request(),ctx);
  assert.equal(listZip(new Uint8Array(await all.arrayBuffer()),{maxEntries:10}).length,5);
  await admin.DELETE(request(undefined,single));
  for (const suffix of ["","&list=1","&page="+page.id,"&zip=1","&file="+image.id]) assert.equal((await view(single+suffix)).status,404);
  assert.equal((await view(full)).status,200);
});

test("a guest's list holds no text, and one page's text is read only through a grant that holds the page", async () => {
  const store = await getStore();
  const p = await store.createProject({name:"Long book",slug:"long-book"});
  const create = (title:string,kind:"user"|"dev",extra={}) => store.createDoc({projectId:p.id,title,kind,content:"TEXT OF "+title,...extra});
  const start = await create("Start","user",{syncPath:"user documentation/secret customer/start.md"});
  const next = await create("Next","user"), dev = await create("Internal","dev"), app = await create("App","user",{appRef:"sales_app"});
  const image = await create("Panel","user",{content:"",syncPath:"user documentation/screen shots/ok.gif",imageHash:"a".repeat(64)});
  const elsewhere = await store.createDoc({projectId:(await store.createProject({name:"Elsewhere",slug:"elsewhere"})).id,title:"Far",kind:"user",content:"FAR"});
  const full = await grant("docs",p.id,{audience:"user"}), single = await grant("docs",p.id,{audience:"user",pageId:start.id});
  const list = await view(full+"&list=1");
  const text = await list.text();
  assert.doesNotMatch(text,/TEXT OF|"content"/);
  assert.deepEqual(JSON.parse(text).pages.map((d:{title:string}) => d.title).sort(),["Next","Start"]);
  assert.deepEqual(await (await view(full+"&page="+next.id)).json(),{title:"Next",updatedAt:next.updatedAt,content:"TEXT OF Next"});
  // Everything outside the grant answers the same as an id that does not exist.
  const none = await (await view(full+"&page=nothing")).text();
  for (const id of [dev.id,app.id,image.id,elsewhere.id,""]) {
    const res = await view(full+"&page="+id);
    assert.equal(res.status,404);
    assert.equal(await res.text(),none);
  }
  assert.equal((await view(single+"&page="+next.id)).status,404);
  assert.equal((await view(full+"&page="+next.id,"another@example.com")).status,404);
  for (const suffix of ["&list=1","&page="+start.id]) assert.doesNotMatch(await (await view(single+suffix)).text(),/secret/i);
  // An open tab asks this each minute. It says whether the link still works, and nothing else.
  const check = await view(full+"&check=1");
  assert.deepEqual([check.status,await check.text()],[204,""]);
  assert.equal((await view(full+"&check=1","another@example.com")).status,404);
  // The next request after a change of access already follows it.
  await admin.DELETE(request(undefined,full));
  for (const suffix of ["&list=1","&check=1","&page="+next.id]) assert.equal((await view(full+suffix)).status,404);
  await store.deleteDoc(start.id);
  for (const suffix of ["&list=1","&check=1","&page="+start.id]) assert.equal((await view(single+suffix)).status,404);
  // A guest who reads one page of many loses that page, and keeps the others.
  const rest = await grant("docs",p.id,{audience:"user"});
  assert.equal((await view(rest+"&check=1&page="+next.id)).status,204);
  for (const id of [start.id,dev.id,app.id,elsewhere.id]) assert.equal((await view(rest+"&check=1&page="+id)).status,404);
});

test("folder links cannot reach parents, siblings, moved files or deleted folders",async()=>{
  const store = await getStore();
  const parent=await store.createDriveFolder({name:"Private",parentId:null});
  const root=await store.createDriveFolder({name:"Shared",parentId:parent.id});
  const child=await store.createDriveFolder({name:"Sub",parentId:root.id});
  const node=await store.upsertDriveFile({key:"drive/doc-1",name:"doc.md",parentId:child.id,contentType:"text/markdown",size:4,addedBy:"you",personId:"member-1"});
  await getObjectStore().put(node.objectKey!,"TEST","text/markdown");
  const link=await grant("folder",root.id);
  // Nor who added it: a guest is told nothing about the people of the workspace (#card1676).
  assert.doesNotMatch(await (await view(link+"&folder="+child.id)).text(),/Private|objectKey|addedBy|"you"|person|member-1/);
  assert.equal(await (await view(link+"&file="+node.id)).text(),"TEST");
  assert.equal((await view(link+"&folder="+parent.id)).status,404);
  await store.updateDriveNode(node.id,{parentId:parent.id});
  assert.equal((await view(link+"&file="+node.id)).status,404);
  assert.equal((await view(link+"&check=1")).status,204);
  assert.equal((await view(link+"&check=1&folder="+child.id)).status,204);
  assert.equal((await view(link+"&check=1&folder="+parent.id)).status,404);
  await store.deleteDriveNode(child.id);
  assert.equal((await view(link+"&check=1&folder="+child.id)).status,404);
  await store.deleteDriveNode(root.id);
  for (const suffix of ["","&check=1"]) assert.equal((await view(link+suffix)).status,404);
});

test("a shared file is read from its storage name in the Drive, and from no other place in the storage", async () => {
  const store = await getStore(), rows = (globalThis as unknown as { __phdStores: { data: { d: { write(ops: object[]): Promise<void> } } } }).__phdStores.data.d;
  const root = await store.createDriveFolder({ name: "Specs", parentId: null });
  const node = await store.upsertDriveFile({ key: "drive/plan-1", name: "plan.md", parentId: root.id, contentType: "text/markdown", size: 4 });
  const link = await grant("folder", root.id);
  for (const [key, seen] of [["drive/aNewVersion1", 200], ["claude/sessions/s1.jsonl", 404], ["drive/../claude/sessions/s1.jsonl", 404]] as const) {
    if (seen === 200) await getObjectStore().put(key, "TEST", "text/markdown");
    await rows.write([{ op: "update", table: "drive_nodes", id: node.id, patch: { object_key: key } }]);
    assert.equal((await view(link + "&file=" + node.id)).status, seen, key);
  }
});

test("project view contains board titles but no workspace data or other project",async()=>{
  const store=await getStore();
  const p=await store.createProject({name:"Example",slug:"example",rootPath:"/private/device"});
  const board=await store.createBoard({title:"Plan",projectId:p.id});
  const col=await store.createColumn({boardId:board.id,title:"Doing"});
  await store.createCard({columnId:col.id,title:"Release",body:"Secret notes"});
  const id=await grant("project",p.id);
  const text=await (await view(id)).text();
  assert.match(text,/Release/);
  assert.doesNotMatch(text,/Secret|private|Internal|credential|repoUrl|rootPath|forgeCredential/i);
  assert.equal((await view(id+"&file=anything")).status,404);
  assert.equal((await view(id+"&zip=1")).status,404);
  assert.deepEqual((await (await view("","wrong@example.com")).json()).items,[]);
});

test("a guest's list stands in the order of its names, whatever the ids are (#card1662)", async () => {
  const store = await getStore();
  for (const name of ["Part 10", "zebra", "Part 9", "Atlas"]) {
    const p = await store.createProject({ name, slug: name.toLowerCase().replace(" ", "-") });
    await grant("project", p.id, { email: "ordered@example.com" });
  }
  const { items } = await (await view("", "ordered@example.com")).json();
  assert.deepEqual(items.map((i: { title: string }) => i.title), ["Atlas", "Part 9", "Part 10", "zebra"]);
});

test("embedded images in the ZIP and viewer must be referenced by a shared page and belong to its project", async () => {
  const {saveAttachment} = await import("../src/lib/attachments");
  const store = await getStore();
  const p = await store.createProject({name:"Pasted images",slug:"pasted"});
  const image = (projectId: string) => saveAttachment({ projectId,bytes:Buffer.from("GIF89apicture"),name:"image.gif",ext:"gif",source:"paste",uploadedBy:"you" });
  const own = await image(p.id);
  const unrelated = await image(p.id);
  const other = await image("other");
  const page = await store.createDoc({projectId:p.id,kind:"user",title:"Welcome",content:"![pic](/api/uploads/"+own.id+") ![wrong](/api/uploads/"+other.id+")"});
  const id = await grant("docs",p.id,{download:true});
  assert.equal((await view(id+"&file=upload-"+own.id)).status,200);
  for(const img of [other,unrelated]) assert.equal((await view(id+"&file=upload-"+img.id)).status,404);
  // A page names itself in the address of its pictures, so showing one reads one page.
  const {content} = await (await view(id+"&page="+page.id)).json();
  assert.ok(content.includes("/api/shared?id="+id+"&page="+page.id+"&file=upload-"+own.id));
  // A tab that was open before pages had an address of their own shows only pictures without one.
  const whole = await (await view(id)).json();
  assert.ok(whole.pages[0].content.includes("](/api/shared?id="+id+"&file=upload-"+own.id));
  const empty = await store.createDoc({projectId:p.id,kind:"user",title:"No picture",content:"none"});
  assert.equal((await view(id+"&page="+page.id+"&file=upload-"+own.id)).status,200);
  assert.equal((await view(id+"&page="+empty.id+"&file=upload-"+own.id)).status,404);
  await store.deleteDoc(empty.id);
  const zip = new Uint8Array(await (await view(id+"&zip=1")).arrayBuffer());
  const files = listZip(zip,{maxEntries:10});
  assert.equal(files.length,2);
  assert.equal(files[0].name,"phd documentation/embedded/"+own.id);
  assert.match(Buffer.from(readZipEntry(zip,files[1],inflateRaw)).toString(),/!\[pic\]\(\.\.\/embedded\//);
});
