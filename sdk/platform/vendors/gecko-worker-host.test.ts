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
globalThis.fetch=async()=>new Response('globalThis.scriptEvidence=[this===self,typeof process,typeof globalThis.process,globalThis===self]');const script={src:'https://fixture.invalid/glue.js',onload(){calls.push(['loaded',this===script]);}};assert.equal(document.head.appendChild(script),script);await Promise.resolve();await Promise.resolve();await Promise.resolve();await new Promise(r=>queueMicrotask(r));
const blob=new Blob(['pthread-source']);const url=URL.createObjectURL(blob);const worker=new Worker(url,{name:'em-pthread-render'});worker.postMessage({next:true},[new GeckoDecoyCanvas(1,1),{type:'native-webgl-surface'},new ArrayBuffer(3)]);const boot=worker.posts[0];assert.equal(boot.message.source,blob);assert.equal(worker.url.endsWith('/gecko-pthread.ts'),true);const posted=worker.posts[1];
console.log(JSON.stringify({calls,events,fired,pixels:Array.from(surface.pixels().slice(0,8)),scriptEvidence,worker:{name:worker.init.name,type:worker.init.type,boot:{...boot.message,source:await boot.message.source.text()},bootReceiver:boot.receiver,postReceiver:posted.receiver,transfers:posted.transfer.map(b=>b.byteLength)}}));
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
    '{"calls":[["commit"],["cursor","pointer"],["cursor","auto"],["loaded",true]],"events":[["first","mouseup"],["second","mouseup",32,16,2],["menu","contextmenu",32,16,2],["key","x","KeyX",88,true]],"fired":[100,101],"pixels":[7,7,7,7,7,7,7,7],"scriptEvidence":[true,"undefined","undefined",false],"worker":{"name":"em-pthread-render","type":"module","boot":{"type":"yore-gecko-pthread","name":"em-pthread-render","engineUrl":"https://fixture.invalid/engine.js","source":"pthread-source","glTrace":false},"bootReceiver":true,"postReceiver":true,"transfers":[3]}}\n',
  );
});
