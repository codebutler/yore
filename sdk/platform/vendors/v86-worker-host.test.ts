import { expect, test } from "bun:test";

// CPU-only recorded bridge fixture; the pinned guest engine is not booted.
const proof = String.raw`
const {strict:assert}=await import('node:assert');const {mock}=await import('bun:test');const {SoftwareCanvas}=await import(SOFTWARE);
let factoryCalls=0;
await mock.module(VENDOR,()=>({default:({XMLHttpRequest})=>{
  factoryCalls++;assert.equal(typeof XMLHttpRequest,'function');
  // The static generated v86 entry owns its private CommonJS export record.
  const module={exports:{}},process=undefined;
  function V86(config){globalThis.created=this;globalThis.ctorEvidence=[config===globalThis.config,typeof module,typeof process,typeof XMLHttpRequest];Object.assign(this,{add_listener(){},keyboard_send_scancodes(){},serial_send_bytes(){},eject_cdrom(){},set_cdrom(){return Promise.resolve();},save_state(){return Promise.resolve(new ArrayBuffer(0));},stop(){},run(){},restart(){}});}
  globalThis.V86=V86;return V86;
}}));
const bus=new EventTarget(),timers=new Map(),intervals=new Map(),posts=[],calls=[];let serial=1;
Object.assign(globalThis,{self:globalThis,OffscreenCanvas:SoftwareCanvas,addEventListener:bus.addEventListener.bind(bus),removeEventListener:bus.removeEventListener.bind(bus),dispatchEvent:bus.dispatchEvent.bind(bus),postMessage(message,transfer){posts.push([message,transfer]);},setTimeout(fn,ms){const id=serial++;timers.set(id,{fn,ms});return id;},clearTimeout(id){timers.delete(id);},setInterval(fn,ms){const id=serial++;intervals.set(id,{fn,ms});return id;},clearInterval(id){intervals.delete(id);}});

const {installV86WorkerHost}=await import(MODULE);const host=installV86WorkerHost();const canvas=host.createCanvas(2,2),container=host.createScreenContainer(canvas),wrapped=container.getElementsByTagName('canvas')[0];assert.equal(wrapped._surface,canvas);wrapped.getContext('2d').putImageData({width:2,height:2,data:new Uint8ClampedArray([1,2,3,255,4,5,6,255,7,8,9,255,10,11,12,255])},0,0);const frame=await host.captureFrame(canvas);assert.notEqual(frame.pixels,canvas.pixels());
let fired=0;const keep=requestAnimationFrame(()=>fired++),cancel=requestAnimationFrame(()=>fired+=10);cancelAnimationFrame(cancel);for(const t of timers.values())t.fn();assert.equal(fired,1);
globalThis.fetch=()=>{throw new Error('fixture must not fetch or boot the guest engine');};globalThis.config={wasm_path:'x',bios:{},vga_bios:{},screen:{container,use_graphical_text:true},disable_keyboard:true,disable_mouse:true,disable_speaker:true,net_device:{},autostart:false};const emulator=host.createEmulator(config);assert.equal(emulator,created);assert.equal(Object.getPrototypeOf(emulator),V86.prototype);assert.equal(factoryCalls,1);
console.log(JSON.stringify({frame:{width:frame.width,height:frame.height,pixels:Array.from(frame.pixels)},box:wrapped.getBoundingClientRect(),size:host.canvasSize(canvas),containerKeys:Object.keys(container),fired,ctorEvidence}));
`;

test("v86 bridge preserves software pixels, opaque identities and factory arguments", async () => {
  const moduleUrl = new URL("./v86-worker-host.ts", import.meta.url).href;
  const softwareUrl = new URL("../../std/software-canvas2d.ts", import.meta.url).href;
  const vendorUrl = new URL("../../../vendor/v86/libv86.mjs", import.meta.url).href;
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
    '{"frame":{"width":2,"height":2,"pixels":[1,2,3,255,4,5,6,255,7,8,9,255,10,11,12,255]},"box":{"width":2,"height":2,"left":0,"top":0,"right":2,"bottom":2},"size":{"width":2,"height":2},"containerKeys":["style","offsetLeft","offsetTop","offsetWidth","offsetHeight","appendChild","addEventListener","removeEventListener","getElementsByTagName"],"fired":1,"ctorEvidence":[true,"object","undefined","function"]}\n',
  );
});
