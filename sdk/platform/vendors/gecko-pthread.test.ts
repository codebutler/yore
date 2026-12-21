import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// This module supplies only the native view protocol; no ANGLE or guest engine runs.
const nativeView = String.raw`
globalThis.calls=[];globalThis.traces=[];console.log=(...args)=>globalThis.traces.push(args.join(" "));globalThis.sentinel={message:'same-native-failure'};
export function openNativeWorkerWebGL(surface,attributes){const calls=globalThis.calls;calls.push(['open',surface.surface,attributes,this.openNativeWorkerWebGL===openNativeWorkerWebGL]);let error=0;const gl={getError(){calls.push(['getError',this===gl]);const code=error;error=0;return code;},clear(mask){calls.push(['clear',this===gl,mask]);error=1280;},getParameter(p){calls.push(['parameter',this===gl,p]);return 77;},getExtension(name){calls.push(['extension',this===gl,name]);return {};},throwing(){throw globalThis.sentinel;}};const view={gl,width:surface.width,height:surface.height,resize(w,h){calls.push(['resize',this===view,w,h]);this.width=w;this.height=h;},onContextLost(fn){globalThis.lose=fn;},onContextRestored(){},isContextLost(){return false;},commit(){calls.push(['commit',this===view]);return true;},dispose(){calls.push(['dispose',this===view]);}};return view;}
`;
const engine = String.raw`
self.onmessage=function(event){if(event.data.type!=='probe')return;const info=event.data.offscreenCanvases.screen,canvas=info.offscreenCanvas;const gl=canvas.getContext('webgl2',{alpha:false});const same=gl===canvas.getContext('webgl2');canvas.width=11;canvas.height=7;gl.getParameter(123);gl.getExtension('mock');gl.clear(3);const code=gl.getError();let identical=false;try{gl.throwing();}catch(error){identical=error===globalThis.sentinel;}let lost=0;canvas.addEventListener('webglcontextlost',event=>{event.preventDefault();lost++;});globalThis.lose();self.postMessage({handler:'geckoOnPresent'});self.postMessage({type:'result',tag:event.data.tag,same,code,identical,lost,width:canvas.width,height:canvas.height,prototype:Object.getPrototypeOf(canvas)===OffscreenCanvas.prototype,mask:[typeof process,typeof globalThis.process,this===self],calls:globalThis.calls,traces:globalThis.traces,canvasLink:gl.canvas===canvas});};self.postMessage({type:'ready'});
`;
const probe = String.raw`
const {strict:assert}=await import('node:assert');
const worker=new Worker(MODULE,{type:'module'}),results=[];
let resolve,reject;const done=new Promise((yes,no)=>{resolve=yes;reject=no;});
const timeout=setTimeout(()=>reject(new Error('pthread bridge timeout')),4000);
const probe=(tag,surface)=>({type:'probe',tag,offscreenCanvases:{screen:{id:'screen',offscreenCanvas:{type:'native-webgl-surface',surface,width:4,height:3,library:'fixture',angleDirectory:'fixture',module:'fixture'}}}});
worker.onerror=event=>reject(new Error(event.message));
worker.onmessage=({data})=>{if(data.type==='ready')worker.postMessage(probe('later',2));if(data.type==='result'){results.push(data);if(results.length===2)resolve();}};
worker.postMessage({type:'yore-gecko-pthread',engineUrl:'https://fixture.invalid/engine.js',name:'em-pthread-render',nativeWebGL:REALIZATION,glTrace:true});
worker.postMessage(probe('early',1));
try {
 await done;
 assert.deepEqual(results.map(r=>r.tag),['early','later']);
 for(const r of results){assert.equal(r.same,true);assert.equal(r.code,1280);assert.equal(r.identical,true);assert.equal(r.lost,1);assert.equal(r.width,11);assert.equal(r.height,7);assert.equal(r.prototype,true);assert.equal(r.canvasLink,true);assert.deepEqual(r.mask,['undefined','object',true]);}
 const calls=results[1].calls;
 assert.deepEqual(calls.filter(c=>c[0]==='open').map(c=>[c[1],c[2],c[3]]),[[1,{alpha:false},true],[2,{alpha:false},true]]);
 assert.equal(calls.filter(c=>c[0]==='commit').length,3);
 for(const call of calls)if(['commit','resize','clear','getError','parameter','extension'].includes(call[0]))assert.equal(call[1],true);
 assert(results[1].traces.includes('[gecko-gl] error 0x500 from clear(0x3)'));
 assert(results[1].traces.includes('[gecko-gl] threw throwing: same-native-failure'));
 console.log('pthread bridge passed');
} finally { clearTimeout(timeout);await worker.terminate(); }
`;

test("Gecko pthread preserves early replay, native view receivers, trace errors and present commits", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gecko-pthread-contract-"));
  try {
    const realization = join(directory, "native-view.mjs");
    await writeFile(realization, nativeView);
    const productionUrl = new URL("./gecko-pthread.ts", import.meta.url).href;
    const vendorUrl = new URL("../../../vendor/gecko/gecko-engine.mjs", import.meta.url).href;
    const enginePath = join(directory, "engine-fixture.mjs");
    const entryPath = join(directory, "pthread-fixture.mjs");
    await writeFile(
      enginePath,
      `const process=undefined,module=undefined,exports=undefined;
export function startPthread(){
${engine}
return Promise.resolve();
}`,
    );
    await writeFile(
      entryPath,
      `import {mock} from "bun:test";
import * as engine from "./engine-fixture.mjs";
const queued=[];const hold=event=>{queued.push(event.data);event.stopImmediatePropagation();};
self.addEventListener("message",hold);
await mock.module(${JSON.stringify(vendorUrl)},()=>engine);
await import(${JSON.stringify(productionUrl)});
self.removeEventListener("message",hold);
for(const data of queued)self.dispatchEvent(new MessageEvent("message",{data}));`,
    );
    const moduleUrl = pathToFileURL(entryPath).href;
    const code = probe.replace(/\b(MODULE|REALIZATION)\b/g, (token) =>
      JSON.stringify(token === "MODULE" ? moduleUrl : pathToFileURL(realization).href),
    );
    const child = Bun.spawn([process.execPath, "--eval", code], { stdout: "pipe", stderr: "pipe" });
    const [status, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(stdout).toBe("pthread bridge passed\n");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const fullDebugProbe = String.raw`
const {strict:assert}=await import('node:assert');
const worker=new Worker(MODULE,{type:'module'}),reports=[];
let resolve,reject;const done=new Promise((yes,no)=>{resolve=yes;reject=no;});
const timeout=setTimeout(()=>reject(new Error('pthread full-debug timeout')),4000);
worker.onerror=event=>{event.preventDefault?.();};
worker.onmessage=({data})=>{
  if(data&&typeof data==='object'&&data.geckoThread){
    reports.push(data);
    if(data.geckoThread==='death')resolve();
  }
};
worker.postMessage({type:'yore-gecko-pthread',engineUrl:'https://fixture.invalid/engine.js',name:'em-pthread-20',threadFullDebug:true});
const memory=new WebAssembly.Memory({initial:2,maximum:2,shared:true});
worker.postMessage({cmd:1,wasmMemory:memory});
worker.postMessage({cmd:2,pthread_ptr:234754048,start_routine:184074,arg:0});
try {
  await done;
  const run=reports.find(r=>r.geckoThread==='run');
  const death=reports.find(r=>r.geckoThread==='death');
  assert.deepEqual(run,{geckoThread:'run',name:'em-pthread-20',ptr:234754048,start:184074,arg:0});
  assert.equal(death.name,'em-pthread-20');
  assert.equal(death.ptr,234754048);
  assert.equal(death.message,'boom from pthread');
  assert.equal(death.memBytes,131072);
  assert.equal(typeof death.stack,'string');
  assert(death.stack.includes('boomFromPthread'),death.stack);
  console.log('pthread full-debug passed');
} finally { clearTimeout(timeout);await worker.terminate(); }
`;

test("Gecko pthread threadFullDebug captures run, memBytes, and uncaught error stacks", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gecko-pthread-fulldebug-"));
  try {
    const productionUrl = new URL("./gecko-pthread.ts", import.meta.url).href;
    const vendorUrl = new URL("../../../vendor/gecko/gecko-engine.mjs", import.meta.url).href;
    const enginePath = join(directory, "engine-crash.mjs");
    const entryPath = join(directory, "pthread-crash.mjs");
    await writeFile(
      enginePath,
      `export function startPthread(){
  self.onmessage=function(event){
    if(event.data&&event.data.cmd===2){
      (function boomFromPthread(){ throw new Error("boom from pthread"); })();
    }
  };
  return Promise.resolve();
}`,
    );
    await writeFile(
      entryPath,
      `import {mock} from "bun:test";
import * as engine from "./engine-crash.mjs";
const queued=[];const hold=event=>{queued.push(event.data);event.stopImmediatePropagation();};
self.addEventListener("message",hold);
await mock.module(${JSON.stringify(vendorUrl)},()=>engine);
await import(${JSON.stringify(productionUrl)});
self.removeEventListener("message",hold);
for(const data of queued)self.dispatchEvent(new MessageEvent("message",{data}));`,
    );
    const moduleUrl = pathToFileURL(entryPath).href;
    const code = fullDebugProbe.replace("MODULE", JSON.stringify(moduleUrl));
    const child = Bun.spawn([process.execPath, "--eval", code], { stdout: "pipe", stderr: "pipe" });
    const [status, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(stdout).toBe("pthread full-debug passed\n");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
