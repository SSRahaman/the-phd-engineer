import test, {after} from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { cachedContext, setupDocs, syncDocs } from "../lib/documentation.mjs";
import { runWorker } from "../lib/hooks.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { cleanup, git, makeRepo, runCli, sandbox } from "./helpers/fixtures.mjs";

after(cleanup);
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const cfg = {deviceId:"mac-user",url:"https://example.invalid"};
const projectId = "website";
function fixture() {
  const box = sandbox();
  const root = makeRepo(path.join(box.root,"work"),box.env);
  const base = setupDocs(root);
  const page = "dev documentation/test.md";
  const file = path.join(base,page);
  const context = {project:{id:projectId},memory:["first"]};
  let bytes = "First draft", uploads = 0, registeredRoot;
  const linked = [];
  const api = {
    get:async (_,o)=>{
      if (o.raw) return {ok:true,status:200,headers:new Headers(),body:Buffer.from(bytes)};
      const sha = hash(bytes);
      return {files:[{path:page,id:"doc",hash:sha,updatedAt:"2020-01-01T00:00:00.000Z"}],
        version:sha, contextVersion:hash(JSON.stringify(context)),context,registeredRoot};
    },
    post:async (url,body)=>{if (url === "/api/agent/link") linked.push(registeredRoot = body.path);return {};},
    put:async ()=>{uploads++;throw new Error("unexpected upload");},
  };
  return {base,file,root,env:box.env,context,linked,uploads:()=>uploads,change:s=>{bytes=s;},place:dir=>{registeredRoot=dir;},
    sync:(opts={})=>syncDocs({api,cfg,env:box.env,root,projectId,...opts})};
}

test("background receiver gets context and safe pages but keeps conflicting edits",async()=>{
  const t=fixture();
  assert.ok(fs.statSync(path.join(t.base,"user documentation/screen shots")).isDirectory());
  assert.equal((await t.sync({mode:"receive"})).status,"Synced");
  assert.equal(fs.readFileSync(t.file,"utf8"),"First draft");
  t.context.memory.push("second");
  t.change("Cloud update");
  fs.writeFileSync(t.file,"Local change");
  assert.equal((await t.sync()).status,"Review needed");
  assert.deepEqual(cachedContext(cfg,projectId,t.root,t.env).memory,["first","second"]);
  assert.equal(fs.readFileSync(t.file,"utf8"),"Local change");
  const pulled=await t.sync({mode:"pull",accept:true});
  assert.equal(fs.readFileSync(path.join(pulled.backup,"dev documentation/test.md"),"utf8"),"Local change");
  assert.equal(fs.readFileSync(t.file,"utf8"),"Cloud update");
  assert.equal(t.uploads(),0);
});

test("older files, a missing folder and a different Git branch never publish",async()=>{
  const t=fixture();
  await t.sync();
  fs.writeFileSync(t.file,"Old draft");
  fs.utimesSync(t.file,1,1);
  assert.match((await t.sync()).detail,/older/);
  git(t.root,t.env,"checkout","-qb","experiment");
  await assert.rejects(t.sync(),/branch/);
  git(t.root,t.env,"checkout","-q","main");
  fs.renameSync(t.base,t.base+" moved");
  await assert.rejects(t.sync({remove:true}),/Missing or unsafe/);
  assert.equal(t.uploads(),0);
});

test("the folder of the project takes its place back from a worktree, and from a folder that is gone (#card1665)",async()=>{
  const t=fixture(), tree=path.join(t.root,".claude/worktrees/fix"), clone=path.join(t.root,"..","clone");
  git(t.root,t.env,"worktree","add","-q","-b","fix",tree);
  git(t.root,t.env,"clone","-q",t.root,clone);
  t.place(tree);                                  // Claude started in the worktree, so Devices names that folder now
  fs.writeFileSync(path.join(t.root,".phd.json"),JSON.stringify({project:projectId}));      // the automatic sync works only in a linked folder
  assert.equal((await t.sync({auto:true})).status,"Synced");
  assert.deepEqual(t.linked,[t.root]);
  await assert.rejects(t.sync({root:tree}),{message:`This is a second working copy (git worktree) of ${t.root}, and the pages of the project come from there. Merge this branch, then run phd docs sync there.`});
  t.place(clone);                                 // which of two clones it is, a person decides
  await assert.rejects(t.sync(),/Another folder is linked/);
  assert.equal(t.linked.length,1);
  fs.rmSync(clone,{recursive:true});
  assert.equal((await t.sync()).status,"Synced");
  assert.deepEqual(t.linked,[t.root,t.root]);
});

test("a worktree that a person linked keeps the place, and one that only a session opened never has it (#card1665, #card1674)",async()=>{
  const fake=await startFakeDashboard({projects:[]});
  try {
    const box=sandbox({PHD_URL:fake.url,PHD_TOKEN:TEST_TOKEN}), own=makeRepo(path.join(box.root,"work"),box.env), tree=path.join(box.root,"next");
    const phd=async(cwd,...args)=>{const r=await runCli(args,{env:box.env,cwd});return r.code===0 ? r : assert.fail(r.stdout+r.stderr);};
    await phd(own,"link","--create","Work");
    git(own,box.env,"add","-A");git(own,box.env,"commit","-qm","link");git(own,box.env,"worktree","add","-q","-b","next",tree);
    const projectId=fake.projects[0].id, place=()=>[...fake.devices.values()][0].paths[projectId];
    const session=root=>runWorker({...box.env,PHD_HOOK_PAYLOAD:JSON.stringify({kind:"start",root,projectId,cwd:root})});
    await session(tree);
    assert.equal(place(),own);
    await phd(tree,"link");
    await session(own);
    assert.equal(place(),tree);
    await phd(tree,"docs","sync");
    await phd(own,"link");                        // and the last word of the person counts
    await session(tree);
    assert.equal(place(),own);
    // where Claude Code makes them, in the folder itself, there is nothing to link, and never a reason for a second project
    const inside=path.join(own,".claude/worktrees/fix");
    git(own,box.env,"worktree","add","-q","-b","fix",inside);
    const before=fs.readFileSync(path.join(inside,".phd.json"),"utf8");
    for (const args of [[],["--project","Work"]])
      assert.match((await phd(inside,"link",...args)).stdout,/This folder is a second working copy \(git worktree\) of .*work, which is linked to Work #proj\d+\. There is nothing to do here\./);
    assert.equal(place(),own);
    assert.equal(fs.readFileSync(path.join(inside,".phd.json"),"utf8"),before);
  } finally { await fake.close(); }
});

test("the download destination cannot be a symbolic link or an unversioned folder",async()=>{
  const t=fixture();
  fs.symlinkSync(path.join(t.root,"README.md"),t.file);
  await assert.rejects(t.sync({mode:"receive"}),/symbolic link/);
  assert.equal(fs.readFileSync(path.join(t.root,"README.md"),"utf8"),"# fixture\n");
  fs.renameSync(path.join(t.root,".git"),path.join(t.root,"moved-git"));
  await assert.rejects(t.sync(),/Git required/);
});
