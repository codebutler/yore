import { expect, test } from "bun:test";

// This CPU-only subprocess owns its compatibility globals; it does not boot a guest engine.
const proof = String.raw`
const {strict:assert}=await import('node:assert');const calls=[],timers=new Map(),workers=[];let serial=1;
class WorkerStub {constructor(url,init){this.url=url;this.init=init;this.posts=[];workers.push(this);}postMessage(message,transfer){this.posts.push({message,transfer,receiver:this===workers.at(-1)});}}
Object.assign(globalThis,{self:globalThis,Worker:WorkerStub,setTimeout(fn,ms){const id=serial++;timers.set(id,{fn,ms});return id;},clearTimeout(id){timers.delete(id);},setInterval(){return serial++;},clearInterval(){}});Object.defineProperty(globalThis,'performance',{configurable:true,value:{now:()=>100}});
const {installGeckoWorkerHost,GeckoDecoyCanvas}=await import(MODULE);const host=installGeckoWorkerHost({engineUrl:'https://fixture.invalid/engine.js',displayPaced:true,onCursor(cursor){calls.push(['cursor',cursor]);},onCommit(){calls.push(['commit']);},clipboard:{readText:async()=>'',writeText:async()=>{}},log(s){calls.push(['log',s]);}});
const {element:canvas,surface}=host.canvas({type:'native-pixel-surface',width:64,height:64});assert.equal(surface.width,64);const context=canvas.getContext('2d');const image={width:64,height:64,data:new Uint8ClampedArray(64*64*4).fill(7)};context.putImageData(image,0,0);context.putImageData(image,0,0);canvas.style.cursor='pointer';canvas.style.cursor='pointer';canvas.style.cursor='auto';
const events=[];const second=e=>events.push(['second',e.type,e.clientX,e.clientY,e.button]);canvas.addEventListener('mouseup',e=>{events.push(['first',e.type]);canvas.removeEventListener('mouseup',second);});canvas.addEventListener('mouseup',second);canvas.addEventListener('contextmenu',e=>events.push(['menu',e.type,e.clientX,e.clientY,e.button]));canvas.addEventListener('keydown',e=>events.push(['key',e.key,e.code,e.keyCode,e.ctrlKey]));
host.dispatchInput({ev:'mouse',kind:'mouseup',fx:.5,fy:.25,button:2,buttons:0});host.dispatchInput({ev:'key',kind:'keydown',key:'x',code:'KeyX',keyCode:88,ctrl:true});
const fired=[];requestAnimationFrame(t=>fired.push(t));host.frameDue();requestAnimationFrame(t=>fired.push(t+1));host.park(true);host.park(false);for(const [id,t]of [...timers]){timers.delete(id);t.fn();}host.stop();
const div=document.createElement('div'),child=document.createElement('span');assert.equal(div.appendChild(child),child);assert.equal(child.parentElement,div);div.removeChild(child);assert.equal(child.parentNode,null);
let dynamicFetches=0;globalThis.fetch=()=>{dynamicFetches++;throw new Error('static Gecko bridge must not fetch executable script');};const script={src:'https://fixture.invalid/glue.js',onload(){throw new Error('script elements no longer load guest glue');}};assert.equal(document.head.appendChild(script),undefined);await Promise.resolve();assert.equal(dynamicFetches,0);
const blob=new Blob(['pthread-source']);const url=URL.createObjectURL(blob);const worker=new Worker(url,{name:'em-pthread-render'});worker.postMessage({next:true},[new GeckoDecoyCanvas(1,1),{type:'native-webgl-surface'},new ArrayBuffer(3)]);const boot=worker.posts[0];assert.equal(Object.hasOwn(boot.message,'source'),false);assert.equal(worker.url.endsWith('/gecko-pthread.ts'),true);const posted=worker.posts[1];
console.log(JSON.stringify({calls,events,fired,pixels:Array.from(surface.pixels().slice(0,8)),dynamicFetches,worker:{name:worker.init.name,type:worker.init.type,boot:boot.message,bootReceiver:boot.receiver,postReceiver:posted.receiver,transfers:posted.transfer.map(b=>b.byteLength)}}));
`;

test("Gecko worker bridge preserves frame pacing, software pixels, input and pthread dispatch", async () => {
  const moduleUrl = new URL("./gecko-worker-host.ts", import.meta.url).href;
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
    '{"calls":[["commit"],["cursor","pointer"],["cursor","auto"]],"events":[["first","mouseup"],["second","mouseup",32,16,2],["menu","contextmenu",32,16,2],["key","x","KeyX",88,true]],"fired":[100,101],"pixels":[7,7,7,7,7,7,7,7],"dynamicFetches":0,"worker":{"name":"em-pthread-render","type":"module","boot":{"type":"yore-gecko-pthread","name":"em-pthread-render","engineUrl":"https://fixture.invalid/engine.js","glTrace":false},"bootReceiver":true,"postReceiver":true,"transfers":[3]}}\n',
  );
});

const imeProof = String.raw`
let serial=1;
Object.assign(globalThis,{self:globalThis,Worker:class{},setTimeout(){return serial++;},clearTimeout(){},setInterval(){return serial++;},clearInterval(){}});
Object.defineProperty(globalThis,'performance',{configurable:true,value:{now:()=>100}});
const {installGeckoWorkerHost}=await import(MODULE);
const host=installGeckoWorkerHost({engineUrl:'https://fixture.invalid/engine.js',displayPaced:false,onCursor(){},onCommit(){},clipboard:{readText:async()=>'',writeText:async()=>{}}});
const {element:canvas}=host.canvas({type:'native-pixel-surface',width:64,height:64});
const events=[];
canvas.addEventListener('keydown',e=>events.push(['down',e.key,e.keyCode]));
canvas.addEventListener('keyup',e=>events.push(['up',e.key,e.keyCode]));
host.dispatchInput({ev:'key',kind:'keydown',key:'Process',code:'KeyA',keyCode:229});
host.dispatchInput({ev:'text',text:'日本'});
host.stop();
console.log(JSON.stringify(events));
`;

test("Gecko worker host forwards committed IME text as keydown/keyup pairs and suppresses Process keys", async () => {
  const moduleUrl = new URL("./gecko-worker-host.ts", import.meta.url).href;
  const child = Bun.spawn(
    [process.execPath, "--eval", imeProof.replace("MODULE", JSON.stringify(moduleUrl))],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(stderr).toBe("");
  expect(code).toBe(0);
  expect(JSON.parse(stdout)).toEqual([
    ["down", "日", 0],
    ["up", "日", 0],
    ["down", "本", 0],
    ["up", "本", 0],
  ]);
});

const hidpiProof = String.raw`
const {strict:assert}=await import('node:assert');
let serial=1;
Object.assign(globalThis,{self:globalThis,Worker:class{},setTimeout(){return serial++;},clearTimeout(){},setInterval(){return serial++;},clearInterval(){}});
Object.defineProperty(globalThis,'performance',{configurable:true,value:{now:()=>100}});
const {installGeckoWorkerHost}=await import(MODULE);
const host=installGeckoWorkerHost({engineUrl:'https://fixture.invalid/engine.js',displayPaced:false,onCursor(){},onCommit(){},clipboard:{readText:async()=>'',writeText:async()=>{}}});
const {element:canvas,surface}=host.canvas({type:'native-pixel-surface',width:1600,height:1200});
host.setLogicalSize(800,600);
assert.equal(canvas.width,1600);
assert.equal(canvas.height,1200);
assert.equal(surface.width,1600);
assert.equal(surface.height,1200);
const rect1=canvas.getBoundingClientRect();
const events=[];
canvas.addEventListener('mousedown',e=>events.push(['down',e.clientX,e.clientY]));
canvas.addEventListener('keydown',e=>events.push(['key',e.key,e.keyCode]));
canvas.addEventListener('compositionstart',e=>events.push(['comp-start',e.data]));
canvas.addEventListener('compositionupdate',e=>events.push(['comp-update',e.data]));
canvas.addEventListener('compositionend',e=>events.push(['comp-end',e.data]));
host.dispatchInput({ev:'mouse',kind:'mousedown',fx:0.5,fy:0.25,button:0,buttons:1});
// Keys with composing=true must be suppressed like Process/229.
host.dispatchInput({ev:'key',kind:'keydown',key:'a',code:'KeyA',keyCode:65,composing:true});
host.dispatchInput({ev:'key',kind:'keydown',key:'b',code:'KeyB',keyCode:66,composing:false});
host.dispatchInput({ev:'compositionstart',data:''});
host.dispatchInput({ev:'compositionupdate',data:'にほ'});
host.dispatchInput({ev:'compositionend',data:'日本'});
// Style width/height updates from gecko.js also keep logical rect synced.
canvas.style.width='1000px';
canvas.style.height='500px';
const rect2=canvas.getBoundingClientRect();
host.dispatchInput({ev:'mouse',kind:'mousedown',fx:0.5,fy:0.5,button:0,buttons:1});
host.stop();
console.log(JSON.stringify({rect1:{w:rect1.width,h:rect1.height},rect2:{w:rect2.width,h:rect2.height},events}));
`;

test("Gecko worker host keeps backing in physical pixels while reporting CSS logical coordinates and suppressing composing keys", async () => {
  const moduleUrl = new URL("./gecko-worker-host.ts", import.meta.url).href;
  const child = Bun.spawn(
    [process.execPath, "--eval", hidpiProof.replace("MODULE", JSON.stringify(moduleUrl))],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(stderr).toBe("");
  expect(code).toBe(0);
  expect(JSON.parse(stdout)).toEqual({
    rect1: { w: 800, h: 600 },
    rect2: { w: 1000, h: 500 },
    events: [
      ["down", 400, 150],
      ["key", "b", 66],
      ["comp-start", ""],
      ["comp-update", "にほ"],
      ["comp-end", "日本"],
      ["down", 500, 250],
    ],
  });
});
