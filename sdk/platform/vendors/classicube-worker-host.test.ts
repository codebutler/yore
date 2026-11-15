import { expect, test } from "bun:test";

// CPU-only recorded bridge fixture; the pinned guest engine is not booted.
const proof = String.raw`
const {strict:assert}=await import('node:assert');const {mock}=await import('bun:test');const {SoftwareCanvas}=await import(SOFTWARE);
let factoryCalls=0;
await mock.module(VENDOR,()=>{
  // Match the generated static vendor module's lexical browser-only prelude.
  const module=undefined,process=undefined;
  return {default:function(config){factoryCalls++;globalThis.factoryEvidence=[this===undefined,typeof module,typeof process,config.canvas===globalThis.keepCanvas,config.locateFile('a.wasm'),config.ccTexturePackUrl];return Promise.resolve({pauseMainLoop(){globalThis.paused=(globalThis.paused||0)+1;}});}};
});
const bus=new EventTarget(),timers=new Map(),intervals=new Map(),posts=[],calls=[];let serial=1;
Object.assign(globalThis,{self:globalThis,OffscreenCanvas:SoftwareCanvas,addEventListener:bus.addEventListener.bind(bus),removeEventListener:bus.removeEventListener.bind(bus),dispatchEvent:bus.dispatchEvent.bind(bus),postMessage(message,transfer){posts.push([message,transfer]);},setTimeout(fn,ms){const id=serial++;timers.set(id,{fn,ms});return id;},clearTimeout(id){timers.delete(id);},setInterval(fn,ms){const id=serial++;intervals.set(id,{fn,ms});return id;},clearInterval(id){intervals.delete(id);}});

const {installClassicubeWorkerHost}=await import(MODULE);const requests=[],records=new Map();const host=await installClassicubeWorkerHost({root:'https://fixture.invalid/',records,onStore(){},onRequest:r=>requests.push(r)});const canvas=new SoftwareCanvas(100,40);assert.equal(await host.canvas(canvas),canvas);const input=[];canvas.addEventListener('mousedown',e=>input.push([e.type,e.clientX,e.clientY]));addEventListener('keydown',e=>input.push([e.type,e.key]));addEventListener('keypress',e=>input.push([e.type,e.charCode]));addEventListener('resize',()=>input.push(['resize',canvas.width,canvas.height]));document.addEventListener('pointerlockchange',()=>input.push(['lock',document.pointerLockElement===canvas]));host.dispatchInput({ev:'mouse',kind:'mousedown',fx:.5,fy:.25});host.dispatchInput({ev:'key',kind:'keydown',key:'c'});host.resize(120,60);canvas.requestPointerLock();document.exitPointerLock();host.pointerLock(true);document.title='Test';alert('Title\n\nBody');open('https://example.invalid/');
globalThis.fetch=()=>{throw new Error('fixture must not fetch or boot the guest engine');};globalThis.keepCanvas=canvas;await host.loadModule({canvas,print(){},printErr(){},setStatus(){},onAbort(){}});host.stop();assert.equal(factoryCalls,1);
console.log(JSON.stringify({input,requests,box:canvas.getBoundingClientRect(),factoryEvidence,paused,keys:Object.keys(canvas)}));
`;

test("ClassiCube bridge preserves input, pointer lock, sizing and loader configuration", async () => {
  const moduleUrl = new URL("./classicube-worker-host.ts", import.meta.url).href;
  const softwareUrl = new URL("../../std/software-canvas2d.ts", import.meta.url).href;
  const vendorUrl = new URL("../../../vendor/classicube/ClassiCube.mjs", import.meta.url).href;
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
    '{"input":[["mousedown",50,10],["keydown","c"],["keypress",99],["resize",120,60],["lock",true]],"requests":[{"type":"pointer-lock","locked":true},{"type":"pointer-lock","locked":false},{"type":"dialog","title":"Title","message":"Body"},{"type":"open-url","url":"https://example.invalid/"}],"box":{"x":0,"y":0,"left":0,"top":0,"width":120,"height":60,"right":120,"bottom":60},"factoryEvidence":[true,"undefined","undefined",true,"https://fixture.invalid/vendor/classicube/a.wasm","https://fixture.invalid/vendor/classicube/default.zip"],"paused":1,"keys":["id","style","getBoundingClientRect","requestPointerLock","focus"]}\n',
  );
});
