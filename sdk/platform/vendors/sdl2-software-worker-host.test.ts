import { expect, test } from "bun:test";

test("SDL worker compatibility routes input and owns its software audio clock", async () => {
  const url = new URL("./sdl2-software-worker-host.ts", import.meta.url).href;
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
    import { strict as assert } from "node:assert";
    import { installSdlWorkerHost } from ${JSON.stringify(url)};
    const worker = new EventTarget(), messages = [];
    Object.assign(globalThis, { self: globalThis,
      addEventListener: worker.addEventListener.bind(worker),
      removeEventListener: worker.removeEventListener.bind(worker),
      dispatchEvent: worker.dispatchEvent.bind(worker),
      postMessage: message => messages.push(message) });
    const host = installSdlWorkerHost({ keyboardTarget: "window" });
    const surface = host.canvas({ type: "native-pixel-surface", width: 20, height: 10 });
    assert.equal(surface.ownerDocument, document);
    assert.equal(surface.clientWidth, 20); assert.equal(surface.clientHeight, 10);
    const events = [];
    surface.addEventListener("mousedown", e => events.push([e.type, e.clientX, e.clientY]));
    document.addEventListener("mouseup", e => events.push([e.type, e.clientX, e.clientY]));
    addEventListener("keydown", e => events.push([e.type, e.key]));
    addEventListener("keypress", e => events.push([e.type, e.charCode]));
    host.dispatchInput({ ev: "mouse", kind: "mousedown", fx: .5, fy: .5 });
    host.dispatchInput({ ev: "mouse", kind: "mouseup", x: 3, y: 4 });
    host.dispatchInput({ ev: "key", kind: "keydown", key: "a" });
    assert.deepEqual(events, [["mousedown",10,5],["mouseup",3,4],["keydown","a"],["keypress",97]]);
    surface.width = 30; assert.equal(surface.clientWidth, 30);
    assert.equal(document.createElement("canvas").width, 1);
    const audio = new AudioContext();
    const node = audio.createScriptProcessor(64, 0, 2);
    node.onaudioprocess = e => { e.outputBuffer.getChannelData(0).fill(.5); };
    await new Promise(resolve => setTimeout(resolve, 30));
    host.stopAudio();
    assert(messages.length > 0);
    assert.equal(messages[0].type, "audio");
    assert.equal(messages[0].channels.length, 2);
    assert.equal(messages[0].channels[0][0], .5);
    const count = messages.length;
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(messages.length, count);
    await audio.close();
  `,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect(stderr).toBe("");
  expect(code).toBe(0);
});
