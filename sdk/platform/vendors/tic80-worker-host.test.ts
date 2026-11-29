import { expect, test } from "bun:test";
import { tic80InputPoint } from "./tic80-worker-host.ts";

test("TIC-80 input coordinates preserve normalized and pixel payloads", () => {
  expect(tic80InputPoint({ fx: 0.5, fy: 0.25 }, 240, 136)).toEqual({ x: 120, y: 34 });
  expect(tic80InputPoint({ x: 17, y: 23 }, 240, 136)).toEqual({ x: 17, y: 23 });
  expect(tic80InputPoint({}, 240, 136)).toEqual({ x: 0, y: 0 });
});

test("TIC-80 worker host preserves canvas input, mount identity and XHR receiver", async () => {
  const url = new URL("./tic80-worker-host.ts", import.meta.url).href;
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
    import { strict as assert } from "node:assert";
    import { installTic80WorkerHost } from ${JSON.stringify(url)};
    const worker = new EventTarget(), requests = [];
    class Xhr { open(...args) { requests.push([this, ...args]); } }
    Object.assign(globalThis, { self: globalThis, XMLHttpRequest: Xhr,
      addEventListener: worker.addEventListener.bind(worker), postMessage() {} });
    const host = installTic80WorkerHost();
    const canvas = await host.canvas({ type: "native-pixel-surface", width: 240, height: 136 });
    const events = [];
    canvas.addEventListener("mousedown", e => events.push([e.type,e.clientX,e.clientY]));
    document.addEventListener("mouseup", e => events.push([e.type,e.clientX,e.clientY]));
    window.addEventListener("keydown", e => events.push([e.type,e.key]));
    window.addEventListener("keypress", e => events.push([e.type,e.charCode]));
    host.dispatchInput({ ev:"mouse", kind:"mousedown", fx:.5, fy:.5 });
    host.dispatchInput({ ev:"mouse", kind:"mouseup", x:2, y:3 });
    host.dispatchInput({ ev:"key", kind:"keydown", key:"a" });
    assert.deepEqual(events, [["mousedown",120,68],["mouseup",2,3],["keydown","a"],["keypress",97]]);
    assert.equal(document.getElementById("canvas"),canvas);
    assert.equal(canvas.clientWidth,240); canvas.width=300; assert.equal(canvas.clientWidth,300);
    const xhr = new Xhr();
    xhr.open("GET", "https://example.invalid/api?fn=save", false, "user", "pass");
    xhr.open("GET", "local.bin", true);
    assert.deepEqual(requests, [[xhr,"GET","data:text/plain,",false,"user","pass"],[xhr,"GET","local.bin",true]]);
    const mounts = [], fs = { mount(...args) { mounts.push([this,...args]); return "mounted"; } };
    globalThis.FS = fs;
    const driver = {};
    host.mountLiveFileSystem(given => { assert.equal(given,fs); return driver; });
    const original = {}, options = {};
    assert.equal(fs.mount(original,options,"/"),"mounted");
    assert.equal(fs.mount(original,options,"/save"),"mounted");
    assert.equal(fs.mount(original,options,"/later"),"mounted");
    assert.deepEqual(mounts, [[fs,original,options,"/"],[fs,driver,{},"/save"],[fs,original,options,"/later"]]);
    let paused=0; globalThis.Module={pauseMainLoop(){paused++;}};
    host.stopAudio(); assert.equal(paused,1);
  `,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect(stderr).toBe("");
  expect(code).toBe(0);
});
