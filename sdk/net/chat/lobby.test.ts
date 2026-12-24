import { expect, test } from "bun:test";

test("lobby subscribers keep synchronous order and observe asynchronous rejection", async () => {
  const moduleUrl = new URL("./lobby.ts", import.meta.url).href;
  const fabricUrl = new URL("../../system/yorenet/internal/fabric.ts", import.meta.url).href;
  const networkUrl = new URL("../../system/yorenet.ts", import.meta.url).href;
  const presenceUrl = new URL("../../system/presence/internal/roster.ts", import.meta.url).href;
  const keysUrl = new URL("../../system/identity/internal/keys.ts", import.meta.url).href;
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
    import { strict as assert } from "node:assert";
    import { mock } from "bun:test";
    const raw = new Map(), order = [], failures = [];
    const room = { getPeers: () => ({}), leave: () => Promise.resolve(), onPeerJoin() {}, onPeerLeave() {},
      makeAction: name => [() => Promise.resolve(), receive => raw.set(name, receive)] };
    const left = [];
    const chatRoom = name => ({ ...room, leave: () => { left.push(name); return Promise.resolve(); } });
    await mock.module(${JSON.stringify(fabricUrl)}, () => ({ SELF: Symbol("self"), getTrystero: () => ({ selfId: "me", joinRoom: () => room }) }));
    await mock.module(${JSON.stringify(networkUrl)}, () => ({ ensureOnline: () => Promise.resolve(), noteActivity() {}, networkState: { on: () => () => {} } }));
    await mock.module(${JSON.stringify(presenceUrl)}, () => ({ start() {}, stop() {}, provenToBe: () => Promise.resolve(true), lobbyLinkOf: () => 1 }));
    const keys = await import(${JSON.stringify(keysUrl)});
    await mock.module(${JSON.stringify(keysUrl)}, () => ({ ...keys, loadOrCreate: () => Promise.resolve({}) }));
    const { joinLobby, signOff, joinChatRoom, getJoinedRoom, leaveChatRoom } = await import(${JSON.stringify(moduleUrl)});
    console.error = (...args) => failures.push(args);
    const { actions } = await joinLobby();
    try {
      const completion = Promise.withResolvers();
      actions.recvIm(() => { order.push("first"); return completion.promise; });
      actions.recvIm(() => { order.push("second"); });
      raw.get("im")({ text: "message" }, "peer");
      assert.deepEqual(order, ["first", "second"]);
      const reason = new Error("subscriber failed");
      completion.reject(reason);
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(failures.length, 1);
      assert.equal(failures[0][2], reason);
      // Signing off leaves the lobby, and no room that a program is still in.
      const driver = { ensureOnline: () => Promise.resolve(), joinRoom: (_, name) => chatRoom(name) };
      const held = await joinChatRoom("held", undefined, driver);
      signOff();
      assert.deepEqual(left, []);
      assert.equal(getJoinedRoom("held"), held);
      leaveChatRoom("held");
      assert.deepEqual(left, ["yore-buzz-room-held"]);
    } finally { signOff(); }
  `,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect(stderr).toBe("");
  expect(code).toBe(0);
});
