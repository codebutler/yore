import { expect, test } from "bun:test";

// Actual CanvasKit fonts/icons/HUD pixels and the audio request clock run on CPU.
// No native GPU, media playback, or Tux Racer game is started.
const proof = String.raw`
const {strict:assert}=await import('node:assert');const {createHash}=await import('node:crypto');const realSetTimeout=setTimeout,realClearTimeout=clearTimeout,nativeFetch=fetch;const watch=realSetTimeout(()=>{throw new Error('Tux compatibility proof timed out');},4000);const bus=new EventTarget(),audio=[],events=[],logs=[],fatal=[],imageLoads=[];
Object.assign(globalThis,{self:globalThis,addEventListener:bus.addEventListener.bind(bus),removeEventListener:bus.removeEventListener.bind(bus),dispatchEvent:bus.dispatchEvent.bind(bus)});
globalThis.fetch=(input,...args)=>{const pending=nativeFetch(input,...args);if(String(input).endsWith('.webp')){let done;imageLoads.push(new Promise(resolve=>{done=resolve;}));return pending.then(response=>{const original=response.arrayBuffer.bind(response);response.arrayBuffer=async()=>{const bytes=await original();queueMicrotask(done);return bytes;};return response;});}return pending;};
const {installTuxracerWorkerHost}=await import(MODULE);const host=await installTuxracerWorkerHost({root:ROOT,scale:1,width:320,height:240,onAudio:r=>audio.push(r),log:t=>logs.push(t),onFatal:m=>fatal.push(m)});await Promise.all(imageLoads);await Promise.resolve();
let clock=1000,serial=1;const timers=new Map();Object.defineProperty(globalThis,'performance',{value:{now:()=>clock},configurable:true});globalThis.setTimeout=(fn,ms)=>{const id=serial++;timers.set(id,{fn,ms});return id;};globalThis.clearTimeout=id=>timers.delete(id);
const sound=new Audio('sound.wav');for(const kind of ['loadedmetadata','canplay','canplaythrough','play','pause','ended'])sound.addEventListener(kind,e=>events.push(e.type));host.audio({id:1,duration:2});sound.volume='.25';sound.muted=true;sound.muted=false;sound.currentTime='0.5';await sound.play();clock=1250;const heardAt=sound.currentTime;sound.pause();sound.currentTime=1;await sound.play();for(const[id,t]of [...timers]){timers.delete(id);t.fn();}assert.equal(sound.ended,true);new Audio('data:audio/wav;base64,AA==');
let drawn=0;const canvas=host.hudCanvas({type:'native-pixel-surface',width:320,height:240},()=>drawn++);const paint=async(fn=()=>{})=>{requestAnimationFrame(fn);for(const[id,t]of [...timers]){timers.delete(id);t.fn(clock);}await Promise.resolve();return createHash('sha256').update(canvas.pixels()).digest('hex');};const hashes=[];hashes.push(await paint());hashes.push(await paint());document.getElementById('game-points').innerText='007';hashes.push(await paint());document.addEventListener('mousemove',e=>events.push([e.type,e.x,e.y]));host.dispatchInput({ev:'mouse',kind:'mousemove',fx:.5,fy:.25});hashes.push(await paint());host.resize(360,260);hashes.push(await paint());const failure=new Error('fixture fatal');failure.stack='fixture-stack';await paint(()=>{throw failure;});host.stop();realClearTimeout(watch);
console.log(JSON.stringify({audio,events,logs,fatal,heardAt,drawn,hashes,dimensions:[canvas.width,canvas.height],images:imageLoads.length,timers:timers.size}));
`;

test("Tux Racer bridge preserves CPU HUD pixels and the audio request clock", async () => {
  const moduleUrl = new URL("./tuxracer-worker-host.ts", import.meta.url).href;
  const root = new URL("../../../", import.meta.url).href;
  const code = proof.replace(/\b(MODULE|ROOT)\b/g, (token) =>
    JSON.stringify(token === "MODULE" ? moduleUrl : root),
  );
  const child = Bun.spawn([process.execPath, "--eval", code], { stdout: "pipe", stderr: "pipe" });
  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(stderr).toBe("");
  expect(status).toBe(0);
  const expected =
    '{"audio":[{"op":"load","id":1,"url":"ROOT_URLsound.wav"},{"op":"volume","id":1,"volume":0.25},{"op":"volume","id":1,"volume":0},{"op":"volume","id":1,"volume":0.25},{"op":"play","id":1,"offset":0.5},{"op":"stop","id":1},{"op":"play","id":1,"offset":1}],"events":["loadedmetadata","canplay","canplaythrough","play","pause","play","ended",["mousemove",160,60]],"logs":["frame 1 (undefinedxundefined)","frame 6 threw: fixture-stack"],"fatal":["fixture fatal"],"heardAt":0.75,"drawn":4,"hashes":["4d3b94453826432aec67d53f9adecd41119817c3a0e2d4af194caf456fae8154","4d3b94453826432aec67d53f9adecd41119817c3a0e2d4af194caf456fae8154","b72f484b8a77d8d26805ca54d8b34d4f0534cdbc52bfd5a68355d27ce4329ec9","b72f484b8a77d8d26805ca54d8b34d4f0534cdbc52bfd5a68355d27ce4329ec9","a00653edc584a456261af0708019e7439af2ea9c39fafd7a07f260902ebf588e"],"dimensions":[360,260],"images":2,"timers":0}\n'.replaceAll(
      "ROOT_URL",
      root,
    );
  expect(stdout).toBe(expected);
});
