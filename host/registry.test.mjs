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
  return {root, service:registry(root,state)};
}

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
