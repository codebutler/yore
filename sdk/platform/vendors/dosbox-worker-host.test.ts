import { expect, test } from "bun:test";

// This CPU-only subprocess owns its compatibility globals; it does not boot a guest engine.
const proof = String.raw`
const {strict:assert}=await import('node:assert');const bus=new EventTarget(),posts=[],received=[];
Object.assign(globalThis,{self:globalThis,addEventListener:bus.addEventListener.bind(bus),removeEventListener:bus.removeEventListener.bind(bus),dispatchEvent:bus.dispatchEvent.bind(bus),postMessage(message,options){posts.push([message,options]);}});
const {installDosboxWorkerHost}=await import(MODULE);const host=installDosboxWorkerHost();const canvas=host.canvas({type:'native-pixel-surface',width:320,height:200});
canvas.addEventListener('mousedown',e=>received.push([e.type,e.clientX,e.clientY,e.detail]));document.addEventListener('keydown',e=>received.push([e.type,e.key,e.keyCode]));document.addEventListener('keypress',e=>received.push([e.type,e.key,e.keyCode]));
host.dispatchInput({ev:'mouse',kind:'mousedown',fx:.5,fy:.25,button:0,detail:2});host.dispatchInput({ev:'key',kind:'keydown',key:'a',keyCode:65});
const dimensions=[canvas.clientWidth,canvas.clientHeight,canvas.getBoundingClientRect()];canvas.width=640;dimensions.push(canvas.clientWidth);
const audio=new AudioContext(),buffer=audio.createBuffer(2,3,22050);buffer.getChannelData(0).set([1,2,3]);buffer.getChannelData(1).set([4,5,6]);const source=audio.createBufferSource();source.buffer=buffer;source.start();
const silent=audio.createBufferSource();silent.buffer=await audio.decodeAudioData(new ArrayBuffer(0));silent.start();
const posted=[];addEventListener('message',e=>posted.push([e.data,e.source===globalThis]));postMessage({legacy:1},'*');await new Promise(r=>setTimeout(r,10));
globalThis.fetch=async()=>new Response('globalThis.Dos=function(canvas,options){globalThis.loaded=[this===undefined,canvas===globalThis.keptCanvas,options.wdosboxUrl,typeof module,typeof process];const ci={ready(){},on(){},shell(){},exit(){}};globalThis.keptCi=ci;return ci;}');
globalThis.keptCanvas=canvas;const dos=await host.loadDos('https://fixture.invalid/');const ci=dos(canvas,{wdosboxUrl:'engine.js',onprogress(){},log(){},onerror(){}});assert.equal(ci,globalThis.keptCi);
console.log(JSON.stringify({received,dimensions,posted,loaded,keys:Object.keys(canvas),audio:posts.map(([m,t])=>[m.type,m.sampleRate,m.length,m.channels.map(c=>Array.from(c)),t.map(b=>b.byteLength)])}));
`;

test("DOSBox worker bridge preserves canvas, input, audio and classic-loader contracts", async () => {
  const moduleUrl = new URL("./dosbox-worker-host.ts", import.meta.url).href;
  const child = Bun.spawn(
    [process.execPath, "--eval", proof.replace("MODULE", JSON.stringify(moduleUrl))],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(stderr).toBe("");
  expect(code).toBe(0);
  // Recorded from the original bridge; includes receiver identities and transfer buffer contents.
  expect(stdout).toBe(
    '{"received":[["mousedown",160,50,2],["keydown","a",65],["keypress","a",97]],"dimensions":[320,200,{"x":0,"y":0,"left":0,"top":0,"width":320,"height":200,"right":320,"bottom":200},640],"posted":[[{"legacy":1},true]],"loaded":[false,true,"engine.js","undefined","undefined"],"keys":["style","getBoundingClientRect","requestPointerLock","exitPointerLock","requestFullscreen","setAttribute","getAttribute","addEventListener","focus","parentElement","toDataURL"],"audio":[["audio",22050,3,[[1,2,3],[4,5,6]],[12,12]]]}\n',
  );
});
