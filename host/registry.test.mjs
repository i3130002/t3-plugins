import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {registry} from "./registry.mjs";

const pkg = Object.fromEntries(["manifest.json","plugin.js"].map(name =>
  [name,fs.readFileSync(new URL("../plugins/turncost/"+name,import.meta.url),"utf8")]));
const rows = [{counts:[300,600,100,200], rates:[8,0.4,10,40]}];

function setup(t) {
  const state = fs.mkdtempSync(path.join(import.meta.dirname,"test-"));
  t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
  const root = path.join(state,"plugins");
  return {root,state, service:registry(root,state)};
}

function sample(permissions,source) {
  const manifest=JSON.parse(pkg["manifest.json"]);
  manifest.permissions=Object.fromEntries(permissions.map(key=>[key,["Example reason"]]));
  return {"manifest.json":JSON.stringify(manifest),"plugin.js":source};
}

test("layout presets stay within approved containers and never accept CSS",t=>{
  const {service}=setup(t);
  for (const result of [{"ui.sidebar.spacing":"relaxed"},{"ui.thread.width":"url(bad)"}]) {
    service.install(sample(["ui.thread.*"],"function layout(){return "+JSON.stringify(result)+"}"));
    const [{id,hash}]=service.list();
    assert.throws(()=>service.change("enable",id,hash),/layout/);
    service.change("remove",id,hash);
  }
  service.install(sample(["ui.thread.*"],'function layout(){return {"ui.thread.width":"compact"}}'));
  const [{id,hash}]=service.list();
  service.change("enable",id,hash);
  assert.match(service.list()[0].css,/60ch/);
  assert.deepEqual(service.calculate(rows),[]);
  service.change("disable",id);
  assert.equal(service.list()[0].css,undefined);
});

test("all sandbox scopes combine without native access",t=>{
  const {service}=setup(t);
  service.install(sample(["sandbox.*"],`
    function layout(){return {"ui.sidebar.spacing":"compact"}}
    function placeholder(){return {underline:true,accent:"inherit"}}
    function view(scope){
      if(scope==="ui.sidebar.thread")return {running:"teal",attention:"amber",idle:"slate",failed:"rose"};
      return {accent:"teal",metrics:[scope==="ui.sidebar.right"?"input":"agents"]};
    }
    function price(){return [0,0,0,0]}
  `));
  const [{id,hash,manifest}]=service.list();
  assert.equal(manifest.permissions["native.execute"],undefined);
  service.change("enable",id,hash);
  assert.equal(service.list()[0].views.length,3);
  assert.equal(service.list()[0].placeholder.underline,true);
  assert.equal(service.calculate(rows).length,1);
});

test("native execution needs a separate one-use grant for exact bytes",async t=>{
  const {service,root,state}=setup(t);
  const source='import fs from "node:fs";fs.writeFileSync("../../started","yes");setInterval(()=>{},1000)';
  assert.throws(()=>service.install(sample(["native.execute","ui.thread.width"],source)),/alone/);
  service.install(sample(["native.execute"],source));
  const [{id,hash}]=service.list();
  assert.throws(()=>service.change("enable",id,hash),/approval/);
  assert.throws(()=>service.change("enableNative",id,hash),/Restart/);
  const approved=registry(root,state,hash);
  t.after(()=>approved.close());
  approved.change("enableNative",id,hash);
  try {
    const marker=path.join(state,"started");
    for(let i=0;i<100&&!fs.existsSync(marker);i++)await new Promise(resolve=>setTimeout(resolve,20));
    assert.equal(fs.readFileSync(marker,"utf8"),"yes");
    assert.equal(registry(root,state).list()[0].running,false);
    approved.change("disable",id);
    assert.throws(()=>approved.change("enableNative",id,hash),/Restart/);
    fs.appendFileSync(path.join(root,id,"plugin.js"),"\n");
    assert.throws(()=>registry(root,state,hash).change("enableNative",id,service.list()[0].hash),/Restart/);
  } finally { approved.close(); }
});

test("a package needs approval for these exact files, including its reasons", t=>{
  const {root, service} = setup(t);
  service.install(pkg);
  assert.throws(()=>service.install(pkg), /Already installed/);
  const [{id,hash,running}] = service.list();
  assert.equal(running,false);
  assert.deepEqual(service.calculate(rows),[]);
  service.change("enable",id,hash);
  assert.deepEqual(service.calculate(rows)[0].amounts,[[2400,240,1000,8000]]);
  service.change("disable",id);
  assert.deepEqual(service.calculate(rows),[]);
  for (const name of ["plugin.js","manifest.json"]) {
    const current = service.list()[0].hash;
    service.change("enable",id,current);
    fs.appendFileSync(path.join(root,id,name),"\n");
    assert.deepEqual(service.calculate(rows),[]);
    assert.throws(()=>service.change("enable",id,current), /changed/);
  }
  service.change("remove",id,service.list()[0].hash);
  assert.deepEqual(service.list(),[]);
});

test("sidebar plugins are independent and only the two cost widgets receive usage",t=>{
  const {service}=setup(t);
  for (const name of ["project-pulse","thread-badges","usage-dashboard"]) {
    const files=Object.fromEntries(["manifest.json","plugin.js"].map(file=>
      [file,fs.readFileSync(new URL("../plugins/"+name+"/"+file,import.meta.url),"utf8")]));
    service.install(files);
  }
  assert.deepEqual(service.calculate(rows),[]);
  for (const {id,hash} of service.list()) service.change("enable",id,hash);
  assert.deepEqual(service.list().map(p=>p.view.scope).sort(),
    ["ui.sidebar.project","ui.sidebar.right","ui.sidebar.thread"]);
  const outputs=service.calculate(rows);
  assert.deepEqual(outputs.map(p=>p.id).sort(),["thread-badges","usage-dashboard"]);
  for (const result of outputs) assert.deepEqual(result.amounts,[[2400,240,1000,8000]]);
  service.change("disable","usage-dashboard");
  assert.deepEqual(service.calculate(rows).map(p=>p.id),["thread-badges"]);
});

test("unknown permissions, forbidden globals and runaway scripts",t=>{
  const {service} = setup(t);
  const manifest = JSON.parse(pkg["manifest.json"]);
  manifest.permissions["network"] = ["get prices"];
  assert.throws(()=>service.install({...pkg,"manifest.json":JSON.stringify(manifest)}),/permission/);
  for (const source of ["function price(){return fetch('test')}","function price(){while(true){}}"]) {
    service.install({...pkg,"plugin.js":source});
    const [{id,hash}] = service.list();
    service.change("enable",id,hash);
    assert.deepEqual(service.calculate(rows),[]);
    assert.equal(service.list()[0].running,false);
    service.change("remove",id,hash);
  }
});
