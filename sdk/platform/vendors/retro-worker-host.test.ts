import { expect, test } from "bun:test";

// CPU-only recorded bridge fixture; the pinned guest engine is not booted.
const proof = String.raw`
const {strict:assert}=await import('node:assert');const {mock}=await import('bun:test');const {runInNewContext}=await import('node:vm');const {SoftwareCanvas}=await import(SOFTWARE);
let factoryCalls=0;
await mock.module(VENDOR,()=>({default:function(config){factoryCalls++;return Reflect.apply(globalThis.fixtureRuntime,this,[config]);}}));
const bus=new EventTarget(),timers=new Map(),intervals=new Map(),posts=[],calls=[];let serial=1;
Object.assign(globalThis,{self:globalThis,OffscreenCanvas:SoftwareCanvas,addEventListener:bus.addEventListener.bind(bus),removeEventListener:bus.removeEventListener.bind(bus),dispatchEvent:bus.dispatchEvent.bind(bus),postMessage(message,transfer){posts.push([message,transfer]);},setTimeout(fn,ms){const id=serial++;timers.set(id,{fn,ms});return id;},clearTimeout(id){timers.delete(id);},setInterval(fn,ms){const id=serial++;intervals.set(id,{fn,ms});return id;},clearInterval(id){intervals.delete(id);}});

const {installRetroWorkerHost}=await import(MODULE);const host=await installRetroWorkerHost({root:'https://fixture.invalid/',scale:2,records:new Map(),onStore(){},onPcm(){},log:t=>calls.push(['log',t])});const canvas=new SoftwareCanvas(100,40);assert.equal(await host.canvas(canvas,()=>{}),canvas);const notices=[];const observer=new ResizeObserver(entries=>notices.push([entries[0].target===canvas,entries[0].contentRect]));const observerKeysBefore=Object.keys(observer);observer.observe(canvas);host.resize(60,30);const nativeFetch=fetch;
globalThis.fetch=(url,...args)=>String(url).startsWith('blob:')?nativeFetch(url,...args):Promise.reject(new Error('unexpected fetch'));
const js='"use strict";var EJS_Runtime=async function(config){globalThis.configEvidence=[this===undefined,typeof module,typeof process,config.canvas===globalThis.keepCanvas,config.noInitialRun,config.getSavExt()];globalThis.wasmBytes=Array.from(new Uint8Array(await(await fetch(config.locateFile("core.wasm"))).arrayBuffer()));const driver={};const FS={filesystems:{IDBFS:driver},mkdir(path){globalThis.calls.push(["mkdir",path]);},writeFile(path,data){globalThis.calls.push(["write",path,typeof data==="string"?data:Array.from(data)]);},mount(given,options,path){globalThis.calls.push(["mount",given===driver,options,path]);},syncfs(populate,callback){globalThis.calls.push(["sync",populate]);callback(null);},readdir(){return [".","..","save.srm"];},isDir(){return false;},stat(){return {mode:32768};},unlink(path){globalThis.calls.push(["unlink",path]);}};return {FS,HEAPU8:Uint8Array.from({length:16},(_,i)=>i),callMain(args){globalThis.calls.push(["main",args]);config.callbacks.setupCoreSettingFile("/settings/core.cfg");},resumeMainLoop(){globalThis.calls.push(["resume"]);},_toggleMainLoop(on){globalThis.calls.push(["toggle",on]);},_system_restart(){globalThis.calls.push(["reset"]);},_simulate_input(...args){globalThis.calls.push(["input",...args]);},_cmd_savefiles(){globalThis.calls.push(["savefiles"]);},_ejs_set_keyboard_enabled(on){globalThis.calls.push(["keyboard",on]);},cwrap(name,type,args){globalThis.calls.push(["cwrap",name,type,args]);return name==="save_state_info"?()=>"4|2|1":(...args)=>{globalThis.calls.push(["load-state",...args]);return 0;};}};}';globalThis.fixtureRuntime=runInNewContext(js+';EJS_Runtime',{globalThis,module:undefined,process:undefined,fetch:(...args)=>globalThis.fetch(...args),Uint8Array,Promise});globalThis.calls=calls;globalThis.keepCanvas=canvas;const bytes=new Uint8Array([9,0,97,115,109,9]);await host.start({core:'gambatte',wasm:bytes.subarray(1,5),rom:Uint8Array.of(3,2,1),fileName:'game.rom',saveExt:'srm'});assert.equal(factoryCalls,1);for(const c of [{cmd:'pause'},{cmd:'resume'},{cmd:'reset'},{cmd:'input',player:1,index:2,value:1},{cmd:'save-state',slot:2},{cmd:'load-state',slot:2}])host.command(c);for(const t of intervals.values())t.fn();host.stop();observer.disconnect();
console.log(JSON.stringify({configEvidence,wasmBytes,notices,observerKeysBefore,observerKeysAfter:Object.keys(observer),box:canvas.getBoundingClientRect(),calls}));
`;

test("Retro bridge preserves core startup, bytes, filesystem calls and state commands", async () => {
  const moduleUrl = new URL("./retro-worker-host.ts", import.meta.url).href;
  const softwareUrl = new URL("../../std/software-canvas2d.ts", import.meta.url).href;
  const vendorUrl = new URL("../../../vendor/emulatorjs/cores/gambatte/core.mjs", import.meta.url)
    .href;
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
    '{"configEvidence":[true,"undefined","undefined",true,true,".srm"],"wasmBytes":[0,97,115,109],"notices":[[true,{"width":100,"height":40}],[true,{"width":120,"height":60}]],"observerKeysBefore":["callback"],"observerKeysAfter":["callback","target"],"box":{"x":0,"y":0,"left":0,"top":0,"width":60,"height":30,"right":60,"bottom":30},"calls":[["mkdir","/home"],["mkdir","/home/web_user"],["mkdir","/home/web_user/.config"],["mkdir","/home/web_user/.config/retroarch"],["write","/home/web_user/.config/retroarch/retroarch.cfg","autosave_interval = 60\\nscreenshot_directory = \\"/\\"\\nblock_sram_overwrite = false\\nvideo_gpu_screenshot = false\\naudio_latency = 64\\nvideo_top_portrait_viewport = true\\nvideo_vsync = true\\nvideo_smooth = false\\nfastforward_ratio = 3.0\\nslowmotion_ratio = 3.0\\nsavefile_directory = \\"/data/saves\\"\\n"],["mkdir","/data"],["mkdir","/data/saves"],["mount",true,{"autoPersist":true},"/data/saves"],["sync",true],["write","/game.rom",[3,2,1]],["main",["/game.rom"]],["mkdir","/settings"],["write","/settings/core.cfg",""],["resume"],["keyboard",0],["toggle",0],["toggle",1],["reset"],["input",1,2,1],["cwrap","save_state_info","string",[]],["unlink","/2-quick.state"],["write","/2-quick.state",[2,3,4,5]],["cwrap","load_state","number",["string","number"]],["load-state","2-quick.state",0],["savefiles"],["log","saves: /data/saves/save.srm"],["savefiles"],["toggle",0]]}\n',
  );
});
