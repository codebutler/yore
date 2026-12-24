import { expect, test } from "bun:test";

/** Runs `body` in a process of its own, where joining a room and the network
 *  are stand-ins. */
async function run(body: string) {
  const at = (path: string) => JSON.stringify(new URL(path, import.meta.url).href);
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
    import { strict as assert } from "node:assert";
    import { mock } from "bun:test";
    const network = [], joins = [];
    const left = () => joins.map((join) => join.left);
    await mock.module(${at("../../../system/yorenet.ts")}, () => ({
      ensureOnline: () => Promise.resolve(),
      networkState: { on: (fn) => { network.push(fn); return () => true; } },
    }));
    await mock.module(${at("../doc.ts")}, () => ({
      joinSession: ({ hooks }) => {
        const { promise, resolve, reject } = Promise.withResolvers();
        const join = { left: 0, hooks, reject,
          arrive: () => resolve({ leave: () => { join.left++; return Promise.resolve(); } }) };
        joins.push(join);
        return promise;
      },
    }));
    const keys = await import(${at("../../../system/identity/internal/keys.ts")});
    const me = { signingPubkey: "self", screenName: "Me" };
    await mock.module(${at("../../../system/identity/internal/keys.ts")}, () => ({
      ...keys, current: () => me, loadOrCreate: () => Promise.resolve(me),
    }));
    const { createYoreLink } = await import(${at("./yorelink-doc.ts")});
    const link = createYoreLink({ appId: "app", scheme: "app", createBinding: () => ({}) });
    const invite = { roomId: "room", secret: "s", hostPubkey: "h" };
    const stops = [], statuses = [];
    const hooks = { onStop: (why) => stops.push(why), onStatus: (s) => statuses.push(s) };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
    ${body}
  `,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect(stderr).toBe("");
  expect(code).toBe(0);
}

test("a room that is joined after the sharing was stopped is left again", async () => {
  await run(`
    const entry = {};
    const start = link.startHost(entry, hooks);
    await settle();
    await link.stopSharing(entry);
    assert.deepEqual(stops, ["left"]);
    const next = {};
    const second = link.startPeer(next, invite);
    await settle();
    joins[0].arrive();
    assert.equal(await start, null);
    joins[1].arrive();
    await second;
    assert.deepEqual(left(), [1, 0]);
    // What the first room still says is not the second one's.
    joins[0].hooks.onTeardown();
    joins[0].hooks.onStatusChange({ state: "connected" });
    await settle();
    assert.equal(link.isSharing(next), true);
    assert.equal(statuses.length, 0);
    await link.stopSharing(next);
    assert.deepEqual(left(), [1, 1]);
  `);
});

test("a guest who could not join is not sharing, and can still leave the window", async () => {
  await run(`
    const entry = {};
    const start = link.startPeer(entry, invite, hooks).then(() => null, (error) => error.message);
    await settle();
    joins[0].reject(new Error("no room"));
    assert.equal(await start, "no room");
    assert.equal(link.isSharing(entry), false);
    assert.deepEqual(stops, []);
    await link.stopSharing(entry);
    assert.deepEqual(stops, ["left"]);
  `);
});

test("a guest who is offline keeps the window, and can still leave it", async () => {
  await run(`
    const entry = {};
    const start = link.startPeer(entry, invite, hooks);
    await settle();
    joins[0].arrive();
    await start;
    joins[0].hooks.onStatusChange({ state: "connected", memberCount: 2, participants: [{}, {}] });
    for (const fn of network) fn("offline", "online");
    await settle();
    assert.equal(link.isSharing(entry), false);
    assert.deepEqual(stops, []);
    assert.equal(statuses.at(-1).state, "disconnected");
    await link.stopSharing(entry);
    await link.stopSharing(entry);
    assert.deepEqual(stops, ["left"]);
  `);
});

test("a guest who leaves as the network goes is told once", async () => {
  await run(`
    const entry = {};
    const start = link.startPeer(entry, invite, hooks);
    await settle();
    joins[0].arrive();
    await start;
    joins[0].hooks.onStatusChange({ state: "connected", memberCount: 2, participants: [{}, {}] });
    const leaving = link.stopSharing(entry);
    for (const fn of network) fn("offline", "online");
    await leaving;
    await settle();
    await link.stopSharing(entry);
    assert.deepEqual(stops, ["left"]);
    assert.equal(statuses.at(-1).state, "connected");
  `);
});

test("a room that fails after the sharing was stopped is no error", async () => {
  await run(`
    const entry = {};
    const start = link.startHost(entry, hooks);
    await settle();
    await link.stopSharing(entry);
    joins[0].reject(new Error("no room"));
    assert.equal(await start, null);
    assert.deepEqual(stops, ["left"]);
  `);
});

test("a guest is connected once its window shows the document", async () => {
  await run(`
    const asked = [];
    const slow = createYoreLink({ appId: "app", scheme: "slow", createBinding: () => ({
      shown: () => new Promise((resolve, reject) => asked.push({ resolve, reject })),
    }) });
    const states = () => statuses.map((s) => s.state);
    const entry = {};
    const start = slow.startPeer(entry, invite, hooks);
    await settle();
    joins[0].arrive();
    await start;
    const says = (state) =>
      joins[0].hooks.onStatusChange({ state, memberCount: 2, participants: [{}, {}] });
    says("connecting");
    assert.equal(asked.length, 0);
    says("connected");
    says("connected");
    assert.equal(asked.length, 1);
    assert.deepEqual(states(), ["connecting", "connecting", "connecting"]);
    // It could not be shown: the next status asks again.
    asked[0].reject(new Error("not yet"));
    await settle();
    says("connected");
    assert.equal(asked.length, 2);
    // The host went meanwhile: the last status counts.
    says("disconnected");
    asked[1].resolve();
    await settle();
    assert.equal(states().at(-1), "disconnected");
    says("connected");
    assert.equal(states().at(-1), "connected");
    assert.equal(statuses.at(-1).memberCount, 2);
    assert.equal(asked.length, 2);
    await slow.stopSharing(entry);

    // A host has it in its window.
    statuses.length = 0;
    const own = slow.startHost({}, hooks);
    await settle();
    joins[1].hooks.onStatusChange({ state: "connected", memberCount: 1, participants: [{}] });
    joins[1].arrive();
    await own;
    assert.deepEqual(states(), ["connected"]);
    assert.equal(asked.length, 2);
    await slow.stopActive();
  `);
});
