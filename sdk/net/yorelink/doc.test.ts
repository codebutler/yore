import { expect, test } from "bun:test";

test("document departure waits for sends, transport and teardown without retaining listeners", async () => {
  const source = new URL("./doc.ts", import.meta.url).href;
  const yjs = new URL("../../../vendor/yjs/yjs.mjs", import.meta.url).href;
  const fabric = new URL("../../system/yorenet/internal/fabric.ts", import.meta.url).href;
  const network = new URL("../../system/yorenet.ts", import.meta.url).href;
  const identity = new URL("../../system/identity/internal/keys.ts", import.meta.url).href;
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
    import { strict as assert } from "node:assert";
    import { mock } from "bun:test";
    import { Y, awarenessProtocol } from ${JSON.stringify(yjs)};
    const sent = Promise.withResolvers(), departed = Promise.withResolvers(), retired = Promise.withResolvers();
    const receivers = new Map(), sends = [], warnings = [];
    let leaveCount = 0, teardownCount = 0, unsubscribeCount = 0;
    console.warn = (...args) => warnings.push(args);
    await mock.module(${JSON.stringify(fabric)}, () => ({ getTrystero: () => ({ joinRoom: () => ({
      makeAction: name => [(payload) => { sends.push([name, payload]); return name === "y-sync" ? sent.promise : Promise.resolve(); }, fn => receivers.set(name, fn)],
      onPeerJoin() {}, onPeerLeave() {}, leave() { leaveCount++; return departed.promise; }
    }) }) }));
    await mock.module(${JSON.stringify(network)}, () => ({ ensureOnline: () => Promise.resolve(),
      networkState: { on: () => () => { unsubscribeCount++; return true; } } }));
    const actualKeys = await import(${JSON.stringify(identity)});
    const who = { signingPubkey: "self", screenName: "Self" };
    await mock.module(${JSON.stringify(identity)}, () => ({ ...actualKeys, current: () => who, loadOrCreate: () => Promise.resolve(who) }));
    const { joinSession } = await import(${JSON.stringify(source)});
    const doc = new Y.Doc(), awareness = new awarenessProtocol.Awareness(doc);
    const session = await joinSession({ roomId: "room", appId: "test", role: "host", ydoc: doc, awareness,
      hooks: { onTeardown() { teardownCount++; return retired.promise; } } });
    doc.getText("text").insert(0, "hello");
    assert(sends.some(([name]) => name === "y-sync"));
    const leaving = session.leave();
    assert.equal(session.leave(), leaving);
    assert.equal(leaveCount, 1); assert.equal(teardownCount, 1); assert.equal(unsubscribeCount, 1);
    const count = sends.length;
    doc.getText("text").insert(0, "after");
    assert.equal(sends.length, count);
    let done = false;
    const result = leaving.then(() => { done = true; }, error => { done = true; return error; });
    departed.resolve(); retired.resolve();
    await new Promise(resolve => setTimeout(resolve, 0)); assert.equal(done, false);
    const sendError = new Error("delivery failed"); sent.reject(sendError);
    await result;
    assert.equal(done, true);
    assert(warnings.some(args => args[1] === sendError));
    awareness.destroy(); doc.destroy();
  `,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect(stderr).toBe("");
  expect(code).toBe(0);
});
