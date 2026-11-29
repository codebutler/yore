import { expect, test } from "bun:test";

// CPU-only recorded bridge fixture; the pinned guest engine is not booted.
const proof = String.raw`
const {strict:assert}=await import('node:assert');const {mock}=await import('bun:test');const {runInNewContext}=await import('node:vm');const {SoftwareCanvas}=await import(SOFTWARE);
const bus=new EventTarget(),timers=new Map(),intervals=new Map(),posts=[],calls=[];let serial=1;
Object.assign(globalThis,{self:globalThis,OffscreenCanvas:SoftwareCanvas,addEventListener:bus.addEventListener.bind(bus),removeEventListener:bus.removeEventListener.bind(bus),dispatchEvent:bus.dispatchEvent.bind(bus),postMessage(message,transfer){posts.push([message,transfer]);},setTimeout(fn,ms){const id=serial++;timers.set(id,{fn,ms});return id;},clearTimeout(id){timers.delete(id);},setInterval(fn,ms){const id=serial++;intervals.set(id,{fn,ms});return id;},clearInterval(id){intervals.delete(id);}});

const source='globalThis.webpackChunkruffle_selfhosted.push([[1],{1:function(module,exports,require){/*RuffleHandle*/globalThis.loaderReceiver=typeof this[1]==="function";require.r(exports);const defaultFn=async function(options){globalThis.initReceiver=this===exports;globalThis.wasmLength=options.module_or_path.byteLength;};class Builder{setPreferredRenderer(v){globalThis.calls.push(["renderer",v]);}setAllowNetworking(v){globalThis.calls.push(["network",v]);}setOpenUrlMode(v){globalThis.calls.push(["urls",v]);}setShowMenu(v){globalThis.calls.push(["menu",v]);}setLetterbox(v){globalThis.calls.push(["letterbox",v]);}setBackgroundColor(v){globalThis.calls.push(["background",v]);}setVolume(v){globalThis.calls.push(["volume",v]);}async build(container,player){globalThis.container=container;globalThis.player=player;player.setMetadata();return {destroy(){globalThis.calls.push(["destroy"]);},renderer_name(){return "fixture-webgl";},load_data(bytes,params,name){globalThis.calls.push(["load",Array.from(bytes),params,name]);},play(){globalThis.calls.push(["play"]);},pause(){globalThis.calls.push(["pause"]);},set_volume(v){globalThis.calls.push(["volume-set",v]);},is_playing(){return true;}};}}require.d(exports,{default:()=>defaultFn,RuffleInstanceBuilder:()=>Builder});}}]);';
globalThis.webpackChunkruffle_selfhosted=[];runInNewContext(source,{globalThis});const chunk=globalThis.webpackChunkruffle_selfhosted[0];await mock.module(VENDOR,()=>({default:chunk}));
const {installRuffleWorkerHost}=await import(MODULE);const events=[],records=new Map();globalThis.fetch=async url=>{assert(String(url).endsWith('.wasm'),'static core must not fetch executable JS');return new Response(Uint8Array.of(1,2,3,4));};globalThis.calls=calls;const host=await installRuffleWorkerHost({root:'https://fixture.invalid/',scale:2,width:100,height:40,storage:new Map([['seed','yes']]),onEvent:e=>events.push(e),onPcm(){},log:t=>calls.push(['log',t])});const canvas=new SoftwareCanvas(200,80);assert.equal(await host.canvas(canvas,()=>{}),canvas);assert.equal(document.createElement('canvas'),canvas);await host.load(Uint8Array.of(70,87,83),'fixture.swf');const input=[];canvas.addEventListener('pointerdown',e=>input.push([e.type,e.clientX,e.clientY,e.pointerId]));container.addEventListener('pointerdown',e=>input.push(['container',e.type,e.clientX,e.clientY]));document.addEventListener('keydown',e=>input.push(['key',e.key]));host.dispatchInput({ev:'mouse',kind:'mousedown',fx:.5,fy:.25});host.dispatchInput({ev:'key',kind:'keydown',key:'r',code:'KeyR'});localStorage.setItem('new','value');localStorage.removeItem('seed');const key=localStorage.key(-1);host.resize(120,60);host.pause();host.play();host.setVolume(.4);for(const t of timers.values())t.fn();host.stop();
console.log(JSON.stringify({loaderReceiver,initReceiver,wasmLength,events,input,key,box:canvas.getBoundingClientRect(),calls,canvasKeys:Object.keys(canvas)}));
`;

test("Ruffle bridge preserves webpack, builder, storage, input and lifetime contracts", async () => {
  const moduleUrl = new URL("./ruffle-worker-host.ts", import.meta.url).href;
  const softwareUrl = new URL("../../std/software-canvas2d.ts", import.meta.url).href;
  const vendorUrl = new URL("../../../vendor/ruffle/core.mjs", import.meta.url).href;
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
    '{"loaderReceiver":true,"initReceiver":true,"wasmLength":4,"events":[{"type":"loaded"},{"type":"storage","key":"new","value":"value"},{"type":"storage","key":"seed","value":null}],"input":[["pointerdown",50,10,1],["container","pointerdown",50,10],["key","r"]],"key":null,"box":{"x":0,"y":0,"left":0,"top":0,"width":120,"height":60,"right":120,"bottom":60},"calls":[["renderer","webgl"],["network","none"],["urls","deny"],["menu",false],["letterbox","on"],["background",0],["volume",1],["log","renderer: fixture-webgl"],["load",[70,87,83],{},"fixture.swf"],["play"],["log","listen canvas pointerdown"],["log","listen DIV pointerdown"],["log","listen document keydown"],["log","key keydown r KeyR"],["log","resize 120x60"],["pause"],["play"],["volume-set",0.4],["log","canvas 200x80 for 120x60 css"],["log","playing: true, frames asked: 0"],["destroy"]],"canvasKeys":["getContext","style","parentElement","children","appendChild","append","removeChild","remove","contains","getRootNode","setAttribute","setAttributeNS","removeAttribute","getAttribute","focus","blur","click","select","querySelector","querySelectorAll","setPointerCapture","releasePointerCapture","tagName","getBoundingClientRect"]}\n',
  );
});
