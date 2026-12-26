import test, {after} from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { cachedContext, setupDocs, syncDocs } from "../lib/documentation.mjs";
import { cleanup, git, makeRepo, sandbox } from "./helpers/fixtures.mjs";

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
  let bytes = "First draft", uploads = 0;
  const api = {
    get:async (_,o)=>{
      if (o.raw) return {ok:true,status:200,headers:new Headers(),body:Buffer.from(bytes)};
      const sha = hash(bytes);
      return {files:[{path:page,id:"doc",hash:sha,updatedAt:"2020-01-01T00:00:00.000Z"}],
        version:sha, contextVersion:hash(JSON.stringify(context)),context};
    },
    post:async ()=>({}),
    put:async ()=>{uploads++;throw new Error("unexpected upload");},
  };
  return {base,file,root,env:box.env,context,uploads:()=>uploads,change:s=>{bytes=s;},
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

test("the download destination cannot be a symbolic link or an unversioned folder",async()=>{
  const t=fixture();
  fs.symlinkSync(path.join(t.root,"README.md"),t.file);
  await assert.rejects(t.sync({mode:"receive"}),/symbolic link/);
  assert.equal(fs.readFileSync(path.join(t.root,"README.md"),"utf8"),"# fixture\n");
  fs.renameSync(path.join(t.root,".git"),path.join(t.root,"moved-git"));
  await assert.rejects(t.sync(),/Git required/);
});
