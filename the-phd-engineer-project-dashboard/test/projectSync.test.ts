import { after, mock, test } from "node:test";
import assert from "node:assert/strict";

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { getStore, resetStores } = await import("../src/lib/store");
const { parseFile, manifest, removePage, fileId, deleted } = await import("../src/lib/docs/projectSync");
const { docsStamp } = await import("../src/lib/docs/pageTree");
const { getDocStore } = await import("../src/lib/store");
const { StaleDoc } = await import("../src/lib/store/rows");
const { rowsInUse } = await import("./rowsInUse");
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
  await removePage(changed,changed.updatedAt,{by:"you"});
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
  await removePage((await store.getDoc(row.id))!,(await store.getDoc(row.id))!.updatedAt,{by:"you"});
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

test("a conversation that goes on leaves the copy on a computer as it is, and what a person changes does not (#card1568)",async()=>{
  const { applySync, forgetSession } = await import("../src/lib/claude/sync");
  const { saveGitSnapshot } = await import("../src/lib/deviceData");
  const { digest } = await import("../src/lib/docs/projectSync");
  const store = await getStore(), who = localPrincipal(), [older,newer] = ["talk-older-0001","talk-newer-0002"];
  const p = await store.createProject({name:"Long talk",slug:"long-talk"});
  await registerDevice({id:"mac-talk",name:"Studio"},who);
  const sent = new Map<string,number>();
  const piece = async(sessionId:string,ts:string,role:"user"|"assistant",content:string,more={})=>{
    const chunk = JSON.stringify({type:role,timestamp:ts,message:{role,content}})+"\n", offset = sent.get(sessionId) ?? 0;
    const r = await applySync({deviceId:"mac-talk",projectId:p.id,sessionId,offset,chunk,cwd:"/work/talk",...more},who);
    assert.ok(r.ok,JSON.stringify(r));
    sent.set(sessionId,r.byteCount);
  };
  const report = (at:string,branch="main")=>saveGitSnapshot(p.id,{deviceId:"mac-talk",deviceName:"Studio",at,repos:[{branch}]});
  const copy = async()=>{
    const snap = (await contextSnapshot(p.id))!;
    // Every `phd` since 0.3.1 works the version out again from the copy it was sent, and refuses a copy that does not fit.
    assert.equal(digest(JSON.stringify(JSON.parse(JSON.stringify(snap.context)))),snap.version);
    return snap;
  };
  await piece(older,"2026-12-01T10:00:00Z","user","Mend the sign-in");
  await piece(newer,"2026-12-01T11:00:00Z","user","Draw the plan");
  await report("2026-12-01T11:01:00Z");
  const first = await copy();
  assert.deepEqual(first.context.sessions.map(s=>[s.id,s.title,s.deviceName]),[[newer,"Draw the plan","Studio"],[older,"Mend the sign-in","Studio"]]);

  await piece(older,"2026-12-01T12:00:00Z","assistant","Done.",{cwd:"/work/talk/src"});
  assert.equal((await copy()).version,first.version,"a further piece, which puts the older one first in every list");
  await piece(newer,"2026-12-01T12:10:00Z","assistant","Here it is.",{event:"end"});
  assert.equal((await copy()).version,first.version,"the end of a conversation");
  await report("2026-12-01T12:11:00Z");
  const { version, context } = await copy();
  assert.equal(version,first.version,"the Git report that the computer sends after each turn, with nothing new in it");
  assert.deepEqual([context.git?.at,context.gitDevices[0].at],["2026-12-01","2026-12-01"],"how old the report is can still be seen");
  mock.timers.enable({apis:["Date"],now:Date.now()+10*60_000});
  try { assert.equal((await copy()).version,first.version,"ten minutes in which nothing happens"); } finally { mock.timers.reset(); }

  const seen = new Set([first.version]);
  for (const [what,change] of Object.entries({
    "a new conversation":()=>piece("talk-third-0003","2026-12-01T13:00:00Z","user","One more thing"),
    "a removed one":()=>forgetSession(newer),
    "another branch":()=>report("2026-12-01T13:01:00Z","sign-in"),
    "a note":()=>store.addMemory({projectId:p.id,content:"Keep it short",author:"you"}),
    "a rule":()=>store.addSopStep({projectId:p.id,text:"Check the label"}),
    "the project's name":()=>store.updateProject(p.id,{name:"Short talk"}),
  })) { await change(); const { version } = await copy(); assert.ok(!seen.has(version),what); seen.add(version); }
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

test("a sync check answers byte for byte what the texts of the pages would give, and reads only the texts it has no fingerprint of",async()=>{
  const { GET } = await import("../src/app/api/projects/[id]/docs/sync/route");
  const { digest, docPath } = await import("../src/lib/docs/projectSync");
  const { contextSnapshot } = await import("../src/lib/projectContext");
  const store = await getStore(), docs = await getDocStore();
  const rows = rowsInUse();
  const p = await store.createProject({name:"Same answer",slug:"same-answer"});
  const path = (s:string)=>({syncPath:s,syncId:fileId(p.id,s)});
  const add = (title:string,content:string,more={})=>store.createDoc({projectId:p.id,kind:"user",title,content,...more});
  const plain = await add("Plain","# Größe\r\n\n“text” \u{1f600}",path("user documentation/plain.md"));
  await add("Empty","",path("user documentation/a/empty.md"));
  await add("Panel","",{...path("user documentation/screen shots/panel.png"),imageHash:"c".repeat(64),sourceTime:"2026-02-01T00:00:00.000Z"});
  await add("Written in the dashboard","no path of its own");
  await add("One app","only there",{appRef:"sales_app"});
  await docs.set(deleted(p.id),fileId(p.id,"user documentation/gone.md"),{at:"2026-03-01T00:00:00.000Z"});
  // What every release before this one answered: a fingerprint of each text, worked out again.
  const fromTexts = async()=>{
    const pages = await store.listDocs(p.id);
    const files = pages.map(d=>({id:d.id,path:docPath(d),hash:d.imageHash||digest(d.content),updatedAt:d.updatedAt,sourceTime:d.sourceTime||d.updatedAt,title:d.title}))
      .sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
    const removed = await docs.query<{at:string}>(deleted(p.id));
    const list = {files,latest:[...files.map(f=>f.updatedAt),...removed.map(r=>r.at)].sort().at(-1)??null,version:digest(JSON.stringify(files.map(f=>[f.path,f.hash,f.updatedAt])))};
    const { context, version } = (await contextSnapshot(p.id,pages))!;
    return {list,context,version};
  };
  let texts = 0; // pages that were read with their text, on any database
  const find = rows.find;
  rows.find = async(table,where,opts)=>{ const found = await find.call(rows,table,where,opts); if (table === "project_docs" && !opts?.only) texts += found.length; return found; };
  const ask = async(query:string)=>{
    texts = 0;
    const text = await (await GET(new Request("http://localhost/api/projects/"+p.id+"/docs/sync"+query,{headers:{"sec-fetch-site":"same-origin"}}),{params:Promise.resolve({id:p.id})})).text();
    return {text,texts};
  };
  const same = async()=>{
    const was = await fromTexts();
    const first = await ask("?manifest=1");
    assert.equal(first.text,JSON.stringify(was.list));
    assert.equal((await ask("?manifest=1&context=new")).text,JSON.stringify({...was.list,contextVersion:was.version,context:was.context}));
    assert.equal((await ask("?manifest=1&context="+was.version)).text,JSON.stringify({...was.list,contextVersion:was.version}));
    const status = JSON.parse((await ask("")).text);
    assert.deepEqual([status.version,status.contextVersion,status.files.length],[was.list.version,was.version,was.list.files.length]);
    return first.texts;
  };
  assert.equal(await same(),0,"no text is read");
  // The release before this one saves a page, and a page from before it is still there: neither has a fingerprint that counts.
  await rows.write([
    {op:"update",table:"project_docs",id:plain.id,patch:{content:"changed by the older release",title:"Plain 2",updated_at:new Date(Date.now()+1000).toISOString()}},
    {op:"insert",table:"project_docs",row:{id:"older",project_id:p.id,kind:"dev",title:"Older",content:"from before",app_ref:null,updated_at:"2026-01-01T00:00:00.000Z",sync_path:null,source_time:null,image_hash:null}},
  ]);
  assert.equal(await same(),2,"two texts are read once");
  assert.equal(await same(),0,"and never again");
  rows.find = find;
});
