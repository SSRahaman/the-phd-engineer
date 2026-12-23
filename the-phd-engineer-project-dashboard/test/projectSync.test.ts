import { after, test } from "node:test";
import assert from "node:assert/strict";

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { getStore, resetStores } = await import("../src/lib/store");
const { parseFile, manifest, removePage, fileId, deleted } = await import("../src/lib/docs/projectSync");
const { docsStamp } = await import("../src/lib/docs/pageTree");
const { getDocStore } = await import("../src/lib/store");
const { StaleDoc } = await import("../src/lib/store/rows");
const { detectedRepository, connectRemote } = await import("../src/lib/autoRepository");
const { localPrincipal } = await import("../src/lib/auth/principal");
const { agentBriefing } = await import("../src/lib/agentBriefing");
const { contextSnapshot } = await import("../src/lib/projectContext");
const { registerDevice, getDevice } = await import("../src/lib/devices");
const { reportingDevice } = await import("../src/lib/deviceData");
const devices = await import("../src/app/api/devices/[id]/route");
after(()=>resetStores());

test("documentation accepts only the two audiences and safe screenshot formats",()=>{
  assert.equal(parseFile("dev documentation/start.md")?.kind,"dev");
  assert.equal(parseFile("user documentation/screen shots/settings.png")?.mime,"image/png");
  for (const file of ["dev documentation/.env.md","dev documentation/../outside.md","user documentation/screen shots/icon.svg","user documentation/.git/config.md","other/file.md","user documentation/screen shots/a.md"])
    assert.equal(parseFile(file),null);
});

test("a stale author cannot overwrite or delete a page and removal records its original path",async()=>{
  const store = await getStore();
  const p = await store.createProject({name:"Concurrent docs",slug:"concurrent"});
  const path = "dev documentation/setup.md";
  const row = await store.createDoc({projectId:p.id,kind:"dev",title:"Setup",content:"a",syncPath:path,syncId:fileId(p.id,path)});
  const a = await manifest(p.id);
  const results = await Promise.allSettled(["b","c"].map(content=>store.updateDoc(row.id,{content},row.updatedAt)));
  assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
  await assert.rejects(store.deleteDoc(row.id,row.updatedAt),StaleDoc);
  const b = await manifest(p.id);
  assert.notEqual(b.version,a.version);
  const changed = await store.getDoc(row.id);
  assert.ok(changed);
  await removePage(changed,changed.updatedAt);
  assert.equal((await manifest(p.id)).files.length,0);
  assert.ok(await (await getDocStore()).get(deleted(p.id),fileId(p.id,path)));
});

test("the page list and the sync status describe the same copies, so an open tab downloads pages only when they changed",async()=>{
  const store = await getStore();
  const p = await store.createProject({name:"Stamp",slug:"stamp"});
  const route = await import("../src/app/api/projects/[id]/docs/route");
  const stamps = async()=>{
    const res = await route.GET(new Request("http://localhost/api/projects/"+p.id+"/docs"),{params:Promise.resolve({id:p.id})});
    const [list,status] = [docsStamp(await res.json()),docsStamp((await manifest(p.id)).files)];
    assert.equal(list,status);
    return list;
  };
  const seen = [await stamps()];
  const path = "user documentation/sales_app/start.md";
  const row = await store.createDoc({projectId:p.id,kind:"user",title:"Start",content:"a",syncPath:path,syncId:fileId(p.id,path)});
  seen.push(await stamps());
  // A page for one app is in neither: the panel is shown for the whole project only.
  await store.createDoc({projectId:p.id,kind:"user",title:"One app",content:"b",appRef:"sales_app"});
  assert.equal(await stamps(),seen[1]);
  await new Promise(r=>setTimeout(r,5));
  await store.updateDoc(row.id,{content:"c"},row.updatedAt);
  seen.push(await stamps());
  await removePage((await store.getDoc(row.id))!,(await store.getDoc(row.id))!.updatedAt);
  assert.equal(await stamps(),seen[0]);
  assert.equal(new Set(seen).size,3);
});

test("a cloud SOP change updates the snapshot and all briefings carry the documentation rule",async()=>{
  const store = await getStore();
  const p = await store.createProject({name:"Project state",slug:"state"});
  const first = await contextSnapshot(p.id);
  const brief = await agentBriefing(p.id);
  assert.ok(first && brief);
  for (const value of [brief.digest,brief.text,brief.sopMarkdown,first.context.workPrompt?.after]) assert.match(value ?? "",/phd docs sync/);
  await store.addSopStep({projectId:p.id,text:"Check the label"});
  const next = await contextSnapshot(p.id);
  assert.notEqual(next?.version,first.version);
  assert.match(next!.context.sopMarkdown,/Check the label/);
});

test("registering a device again cannot resume a dashboard pause",async()=>{
  const who = localPrincipal(), id = "mac-offline";
  await registerDevice({id},who);
  const change = (offline:boolean) => devices.PATCH(new Request("http://localhost/api/devices/"+id,{method:"PATCH",headers:{"sec-fetch-site":"same-origin","content-type":"application/json"},body:JSON.stringify({offline})}),{params:Promise.resolve({id})});
  assert.equal((await change(true)).status,200);
  await registerDevice({id},who);
  assert.equal((await getDevice(id))?.offline,true);
  assert.ok("error" in await reportingDevice(who,id,true));
  assert.equal((await change(false)).status,200);
  assert.equal((await getDevice(id))?.offline,false);
});

test("GitHub and GitLab remotes omit credentials and a different device cannot redirect the project",async()=>{
  assert.equal(detectedRepository("https://user:dummy@github.com/team/site.git")?.webUrl,"https://github.com/team/site");
  assert.equal(detectedRepository("git@gitlab.com:org/group/repo.git")?.webUrl,"https://gitlab.com/org/group/repo");
  assert.equal(detectedRepository("https://github.invalid/org/test"),null);
  const store=await getStore(), p=await store.createProject({name:"Remote",slug:"remote"});
  await connectRemote(p.id,"git@github.com:team/web.git",localPrincipal());
  await connectRemote(p.id,"git@gitlab.com:other/app.git",localPrincipal());
  assert.equal((await store.getProject(p.id))?.repoUrl,"https://github.com/team/web");
});

test("saving a new page does not read the project's other pages, and still cannot take a path that is in use",async()=>{
  const { PUT } = await import("../src/app/api/projects/[id]/docs/sync/route");
  const { digest } = await import("../src/lib/docs/projectSync");
  const store = await getStore();
  const p = await store.createProject({name:"Many pages",slug:"many-pages"});
  await registerDevice({id:"mac-many"},localPrincipal());
  const { linkDevicePath } = await import("../src/lib/devices");
  await linkDevicePath("mac-many",p.id,"/work/many");
  let clock = Date.now()-60000;
  const put = async(path:string,text="# "+path)=>{
    const body = {deviceId:"mac-many",root:"/work/many",git:true,path,base:null,id:null,remove:false,mtime:new Date(clock+=10).toISOString(),hash:digest(text),data:Buffer.from(text).toString("base64")};
    return (await PUT(new Request("http://localhost/api/projects/"+p.id+"/docs/sync",{method:"PUT",headers:{"sec-fetch-site":"same-origin","content-type":"application/json"},body:JSON.stringify(body)}),{params:Promise.resolve({id:p.id})})).status;
  };
  const written = await store.createDoc({projectId:p.id,kind:"dev",title:"Written in the dashboard",content:"a"});
  const lists = {n:0}, real = [store.listDocs,store.listDocInfo] as const;
  store.listDocs = (...a) => { lists.n++; return real[0].apply(store,a); };
  store.listDocInfo = (...a) => { lists.n++; return real[1].apply(store,a); };
  try {
    for (const n of [1,2,3]) assert.equal(await put("dev documentation/new "+n+".md"),201);
    assert.equal(lists.n,0);
    assert.equal(await put("dev documentation/NEW 1.md"),409,"the same name in other letters is the same file on a Mac");
    assert.equal(await put("dev documentation/page-"+written.id+".md"),409);
    assert.equal(await put("dev documentation/PAGE-"+written.id.toUpperCase()+".md"),409);
    assert.equal(await put("dev documentation/page-about-us.md"),201);
  } finally { [store.listDocs,store.listDocInfo] = real; }
  assert.equal((await manifest(p.id)).files.length,5);
});
