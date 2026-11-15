import { expect, test } from "bun:test";

// CPU-only recorded bridge fixture; the pinned guest engine is not booted.
const proof = String.raw`
const {strict:assert}=await import('node:assert');const {mock}=await import('bun:test');const {SoftwareCanvas}=await import(SOFTWARE);
await mock.module(VENDOR,()=>{
const module=undefined,process=undefined;
const factory=globalThis.publishedFactory=function(config){globalThis.factoryEvidence=[this===undefined,typeof module,typeof process,config===globalThis.config];const FS={mkdir(){},createDataFile(){},mount(){},filesystems:{IDBFS:{}},addRunDependency(){},removeRunDependency(){},syncfs(){},analyzePath(){return {exists:true};},writeFile(){},readFile(){return '';}};globalThis.runtime={FS};globalThis.factoryPromise=Promise.resolve(globalThis.runtime);return globalThis.factoryPromise;};return {default:factory};
});
const bus=new EventTarget(),timers=new Map(),intervals=new Map(),posts=[],calls=[];let serial=1;
Object.assign(globalThis,{self:globalThis,OffscreenCanvas:SoftwareCanvas,addEventListener:bus.addEventListener.bind(bus),removeEventListener:bus.removeEventListener.bind(bus),dispatchEvent:bus.dispatchEvent.bind(bus),postMessage(message,transfer){posts.push([message,transfer]);},setTimeout(fn,ms){const id=serial++;timers.set(id,{fn,ms});return id;},clearTimeout(id){timers.delete(id);},setInterval(fn,ms){const id=serial++;intervals.set(id,{fn,ms});return id;},clearInterval(id){intervals.delete(id);}});

const {installScummWorkerHost}=await import(MODULE);const host=installScummWorkerHost();const canvas=host.canvas({type:'native-pixel-surface',width:100,height:40});const input=[];
canvas.addEventListener('mousedown',e=>input.push([e.type,e.clientX,e.clientY,e.detail]));document.addEventListener('mouseup',e=>input.push([e.type,e.clientX,e.clientY]));window.addEventListener('keydown',e=>input.push([e.type,e.key,e.keyCode]));
host.dispatchInput({ev:'mouse',kind:'mousedown',fx:.5,fy:.25});host.dispatchInput({ev:'mouse',kind:'mouseup',x:3,y:4});host.dispatchInput({ev:'key',kind:'keydown',key:'s',keyCode:83});
const ac=new AudioContext(),node=ac.createScriptProcessor(4,0,2);node.onaudioprocess=e=>{e.outputBuffer.getChannelData(0).set([1,2,3,4]);e.outputBuffer.getChannelData(1).set([5,6,7,8]);};for(const t of intervals.values())t.fn();host.stopAudio();assert.equal(intervals.size,0);
globalThis.fetch=()=>{throw new Error('fixture must not fetch or boot the guest engine');};const factory=await host.loadModule();globalThis.config={canvas,arguments:[],locateFile:x=>x,preRun(){},print(){},printErr(){},setStatus(){},monitorRunDependencies(){},quit(){throw new Error('quit');}};assert.equal(factory,globalThis.publishedFactory);const promise=factory(config);assert.equal(promise,globalThis.factoryPromise);assert.equal(await promise,globalThis.runtime);
console.log(JSON.stringify({input,keys:Object.keys(canvas),box:canvas.getBoundingClientRect(),factoryEvidence,audio:posts.map(([m,t])=>[m.type,m.sampleRate,m.bufferSize,m.channels.map(c=>Array.from(c)),t.map(b=>b.byteLength)])}));
`;

test("ScummVM bridge preserves input, PCM and factory identities", async () => {
  const moduleUrl = new URL("./scummvm-worker-host.ts", import.meta.url).href;
  const softwareUrl = new URL("../../std/software-canvas2d.ts", import.meta.url).href;
  const vendorUrl = new URL("../../../vendor/scummvm/scummvm.mjs", import.meta.url).href;
  const code = proof.replace(/\b(SOFTWARE|MODULE|VENDOR)\b/g, (token) =>
    JSON.stringify(token === "MODULE" ? moduleUrl : token === "VENDOR" ? vendorUrl : softwareUrl),
  );
  const child = Bun.spawn([process.execPath, "--eval", code], { stdout: "pipe", stderr: "pipe" });
  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(stderr).toBe("");
  expect(status).toBe(0);
  // Recorded from the original bridge, including payload, receiver and property-order oracles.
  expect(stdout).toBe(
    '{"input":[["mousedown",50,10,1],["mouseup",3,4],["keydown","s",83]],"keys":["style","getBoundingClientRect","requestPointerLock","exitPointerLock","requestFullscreen","setAttribute","getAttribute","addEventListener","focus","parentElement"],"box":{"x":0,"y":0,"left":0,"top":0,"width":100,"height":40,"right":100,"bottom":40},"factoryEvidence":[true,"undefined","undefined",true],"audio":[["audio",44100,4,[[1,2,3,4],[5,6,7,8]],[16,16]]]}\n',
  );
});
