// Who a session takes for its host, and under whose key it lists people. The
// room is a stand-in; the proofs in it are the real ones.

import { afterEach, expect, mock, spyOn, test } from "bun:test";
import {
  awarenessProtocol,
  decoding,
  encoding,
  syncProtocol,
  Y,
} from "../../../vendor/yjs/yjs.mjs";
import { installPeerProof } from "../../system/yorenet/internal/peer-proof.ts";
import { FakeRoom, joinRooms } from "../../system/yorenet/internal/testing/fake-connections.ts";
import * as actualKeys from "../../system/identity/internal/keys.ts";

const HOST = "a1".repeat(32);
const ME = "b2".repeat(32);
const OTHER = "c3".repeat(32);

const signature = (key: string, tag: string, parts: readonly string[]) =>
  new Bun.CryptoHasher("sha512").update(JSON.stringify([key, tag, parts])).digest("hex");
await mock.module("../../system/identity/internal/system-signature.ts", () => ({
  signSystem: (key: string, tag: string, parts: string[]) =>
    Promise.resolve(signature(key, tag, parts)),
  verifySystem: (key: string, tag: string, parts: string[], sig: string) =>
    Promise.resolve(sig === signature(key, tag, parts)),
}));
const me = { signingPubkey: ME, screenName: "Me" };
await mock.module("../../system/identity/internal/keys.ts", () => ({
  ...actualKeys,
  current: () => me,
  loadOrCreate: () => Promise.resolve(me),
}));
await mock.module("../../system/yorenet.ts", () => ({
  ensureOnline: () => Promise.resolve(),
  networkState: { on: () => () => true },
}));
let room = new FakeRoom();
await mock.module("../../system/yorenet/internal/fabric.ts", () => ({
  SELF: "self",
  getTrystero: () => ({
    joinRoom: () => ({
      makeAction: room.makeAction.bind(room),
      onPeerJoin: room.onPeerJoin.bind(room),
      onPeerLeave: room.onPeerLeave.bind(room),
      getPeers: room.getPeers.bind(room),
      leave: () => Promise.resolve(),
    }),
  }),
}));

const { joinSession } = await import("./doc.ts");
type Status = Parameters<
  NonNullable<NonNullable<Parameters<typeof joinSession>[0]["hooks"]>["onStatusChange"]>
>[0];

const ends: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const end of ends.splice(0)) await end();
});

async function session(role: "host" | "peer", accepts?: (document: Y.Doc) => boolean) {
  room = new FakeRoom();
  const mine = room;
  const doc = new Y.Doc();
  const awareness = new awarenessProtocol.Awareness(doc);
  let status: Status | undefined;
  const over: (string | undefined)[] = [];
  const { leave } = await joinSession({
    roomId: "room",
    appId: "app",
    role,
    ...(role === "peer" ? { expectHostPubkey: HOST } : { docName: "Mine" }),
    ydoc: doc,
    awareness,
    ...(accepts ? { accepts } : {}),
    hooks: { onStatusChange: (s) => (status = s), onTeardown: (reason) => over.push(reason) },
  });
  ends.push(async () => {
    await leave();
    awareness.destroy();
    doc.destroy();
  });
  return { room: mine, doc, over, status: () => status as Status };
}

/** Somebody else's end: a room, the key it can prove, if any, and the document
 *  it gives to whoever asks. With none it never answers. */
function computer(key: string | null, document: Y.Doc | null = new Y.Doc()) {
  const theirs = new FakeRoom();
  if (document) {
    const [send, receive] = theirs.makeAction("y-sync");
    receive((message, peerId) => {
      const answer = encoding.createEncoder();
      syncProtocol.readSyncMessage(
        decoding.createDecoder(message as Uint8Array),
        answer,
        document,
        "remote",
      );
      if (encoding.length(answer)) void send(encoding.toUint8Array(answer), peerId);
    });
  }
  const proof = key
    ? installPeerProof(theirs, { app: "app", room: "room", key: () => Promise.resolve(key) })
    : null;
  if (proof)
    ends.push(() => {
      proof.stop();
      return Promise.resolve();
    });
  return theirs;
}
const says = (from: FakeRoom, pubkey: string, role: string, screenName: string) =>
  from.makeAction("presence")[0]({ pubkey, role, screenName, docName: "Plan", ts: 1 });
const settled = () => Bun.sleep(20);

test("a change the app cannot hold ends the session and is not in the document", async () => {
  const mine = await session("host", (document) => document.getText("content").length <= 10);
  const text = mine.doc.getText("content");
  text.insert(0, "Milk");
  const other = computer(null);
  joinRooms(mine.room, "me", other, "other");
  const theirs = new Y.Doc();
  Y.applyUpdate(theirs, Y.encodeStateAsUpdate(mine.doc));
  const [send] = other.makeAction("y-sync");
  const share = () => {
    const encoder = encoding.createEncoder();
    syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(theirs));
    void send(encoding.toUint8Array(encoder));
  };
  theirs.getText("content").insert(4, ", eggs");
  share();
  await settled();
  expect(text.toString()).toBe("Milk, eggs");
  // What is written here counts too.
  text.delete(4, 6);
  text.insert(4, ", tea");
  theirs.getText("content").insert(0, "a".repeat(8));
  share();
  await settled();
  expect(text.toString()).toBe("Milk, tea");
  expect(mine.over).toEqual(["refused"]);
});

test("a guest is connected once the host has proven the invite's key", async () => {
  const guest = await session("peer");
  const host = computer(HOST);
  joinRooms(guest.room, "me", host, "host");
  void says(host, HOST, "host", "Ada");
  await settled();
  expect(guest.status()).toMatchObject({
    state: "connected",
    hostName: "Ada",
    hostDocName: "Plan",
    hostProblem: "",
    memberCount: 2,
  });
  expect(guest.status().participants[1]).toEqual({
    name: "Ada",
    role: "host",
    isSelf: false,
    pubkey: HOST,
  });
  guest.room.leave("host");
  expect(guest.status()).toMatchObject({ state: "disconnected", hostName: "", hostProblem: "" });
});

test("somebody with the link who passes everything on is not the host", async () => {
  const guest = await session("peer");
  // Between the two, over a connection to each, it carries all that both say.
  const [toGuest, toHost, host] = [computer(null), computer(null), computer(HOST)];
  for (const action of ["proof", "hv-chal", "hv-resp"]) {
    const [say] = toGuest.makeAction(action);
    const [ask, answer] = toHost.makeAction(action);
    toGuest.makeAction(action)[1]((data) => ask(data));
    answer((data) => say(data));
  }
  joinRooms(toHost, "me", host, "host");
  joinRooms(guest.room, "me", toGuest, "host");
  void says(toGuest, HOST, "host", "Ada");
  await settled();
  expect(host.sent.some(({ data }) => (data as { t?: string }).t === "is")).toBe(true);
  expect(guest.status()).toMatchObject({
    state: "disconnected",
    hostName: "",
    hostDocName: "",
    hostProblem: "The host is unverified. You can only read.",
  });
  expect(guest.status().participants[1]).toEqual({
    name: "Ada",
    role: "host",
    isSelf: false,
    unproven: "Unverified",
  });
  // The host itself comes, and is taken.
  const direct = computer(HOST);
  joinRooms(guest.room, "me", direct, "host-2");
  void says(direct, HOST, "host", "Ada");
  await settled();
  expect(guest.status()).toMatchObject({ state: "connected", hostName: "Ada", hostProblem: "" });
  expect(guest.status().participants.map((p) => p.unproven)).toEqual([
    undefined,
    undefined,
    "Unverified",
  ]);
});

test("a guest may write once the host's document has come, and not before", async () => {
  const guest = await session("peer");
  const text = guest.doc.getText("content");
  const host = computer(HOST, null);
  joinRooms(guest.room, "me", host, "host");
  void says(host, HOST, "host", "Ada");
  await settled();
  expect(guest.status()).toMatchObject({ state: "connecting", hostName: "Ada", hostProblem: "" });

  // What another guest has of it may be older.
  const document = new Y.Doc();
  document.getText("content").insert(0, "Milk");
  const bob = computer(OTHER, document);
  joinRooms(guest.room, "me", bob, "bob");
  void says(bob, OTHER, "peer", "Bob");
  await settled();
  expect(text.toString()).toBe("Milk");
  expect(guest.status().state).toBe("connecting");

  // A change of the host's is not all of it either.
  const [send] = host.makeAction("y-sync");
  const say = (write: (encoder: ReturnType<typeof encoding.createEncoder>) => void) => {
    const encoder = encoding.createEncoder();
    write(encoder);
    void send(encoding.toUint8Array(encoder));
  };
  document.getText("content").insert(4, ", eggs");
  say((encoder) => {
    syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(document));
  });
  await settled();
  expect(guest.status().state).toBe("connecting");
  document.getText("content").insert(10, ", tea");
  say((encoder) => {
    syncProtocol.writeSyncStep2(encoder, document);
  });
  await settled();
  expect(guest.status()).toMatchObject({ state: "connected", hostName: "Ada" });
  expect(text.toString()).toBe("Milk, eggs, tea");

  // It keeps the document while the host is gone, and goes on with it at once.
  guest.room.leave("host");
  expect(guest.status().state).toBe("disconnected");
  const again = computer(HOST, null);
  joinRooms(guest.room, "me", again, "host-2");
  void says(again, HOST, "host", "Ada");
  await settled();
  expect(guest.status().state).toBe("connected");
});

test("a guest asks again for a document that got lost on its way", async () => {
  // Its waits, which this test says when they are over.
  const waits: { readonly ms: number; readonly isOver: () => void }[] = [];
  const later = globalThis.setTimeout;
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms = 0) => {
    if (ms < 15_000) return later(fn, ms);
    waits.push({ ms, isOver: fn });
    return later(() => {}, 0);
  }) as typeof setTimeout);
  try {
    const guest = await session("peer");
    const document = new Y.Doc();
    document.getText("content").insert(0, "Milk");
    const host = computer(HOST, document);
    let losses = 3;
    const isLost = (action: string) => action === "y-sync" && losses-- > 0;
    joinRooms(guest.room, "me", host, "host");
    const { deliver } = host;
    host.deliver = (action, data, to) => {
      if (!isLost(action)) deliver(action, data, to);
    };
    void says(host, HOST, "host", "Ada");
    await settled();
    expect(guest.status()).toMatchObject({ state: "connecting", hostName: "Ada" });
    for (const ms of [15_000, 30_000]) {
      expect(waits.at(-1)?.ms).toBe(ms);
      waits.at(-1)?.isOver();
      await settled();
      expect(guest.status().state).toBe("connecting");
    }
    expect(waits.at(-1)?.ms).toBe(60_000);
    waits.at(-1)?.isOver();
    await settled();
    expect(guest.status().state).toBe("connected");
    expect(guest.doc.getText("content").toString()).toBe("Milk");
  } finally {
    timers.mockRestore();
  }
});

test("whoever asks again while the answer is still going out gets no second one", async () => {
  const host = await session("host");
  host.doc.getText("content").insert(0, "Milk");
  const guest = computer(null, null);
  joinRooms(host.room, "me", guest, "guest");
  await settled();
  const answers = () =>
    host.room.sent.filter(
      ({ action, data }) =>
        action === "y-sync" && (data as Uint8Array)[0] === syncProtocol.messageYjsSyncStep2,
    ).length;
  const [send] = guest.makeAction("y-sync");
  const ask = async () => {
    const encoder = encoding.createEncoder();
    syncProtocol.writeSyncStep1(encoder, new Y.Doc());
    void send(encoding.toUint8Array(encoder));
    await settled();
  };
  const sent = Promise.withResolvers<void>();
  host.room.sending = sent.promise;
  await ask();
  await ask();
  expect(answers()).toBe(1);
  // It is through, or lost: the next question is answered.
  sent.resolve();
  await settled();
  await ask();
  expect(answers()).toBe(2);
  // Nor does one who comes back wait for the answer over the old connection.
  const stalled = Promise.withResolvers<void>();
  host.room.sending = stalled.promise;
  await ask();
  host.room.leave("guest");
  joinRooms(host.room, "me", guest, "guest");
  host.room.sending = Promise.resolve();
  await ask();
  stalled.resolve();
  expect(answers()).toBe(4);
});

test("a host lists nobody under a key of somebody else", async () => {
  const host = await session("host");
  const [bob, mallory] = [computer(OTHER), computer(ME)];
  joinRooms(host.room, "me", mallory, "m");
  void says(mallory, OTHER, "peer", "Bob");
  await settled();
  expect(host.status().participants.slice(1)).toEqual([
    { name: "Bob", role: "peer", isSelf: false, unproven: "Unverified" },
  ]);
  joinRooms(host.room, "me", bob, "b");
  void says(bob, OTHER, "peer", "Bob");
  await settled();
  expect(host.status().participants.slice(1)).toMatchObject([
    { name: "Bob", pubkey: OTHER },
    { name: "Bob", unproven: "Unverified" },
  ]);
});

test("a guest does not wait for a host that left before it was proven", async () => {
  // The guest's own time, which this test says when it is up.
  let timeIsUp = () => {};
  const later = globalThis.setTimeout;
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((
    fn: () => void,
    ms?: number,
  ) => {
    if (ms !== 8000) return later(fn, ms);
    timeIsUp = fn;
    return later(() => {}, 0);
  }) as typeof setTimeout);
  try {
    const guest = await session("peer");
    // Two that answer nothing: their proofs stay undecided.
    const [first, second] = [new FakeRoom(), new FakeRoom()];
    joinRooms(guest.room, "me", first, "first");
    void says(first, HOST, "host", "Ada");
    joinRooms(guest.room, "me", second, "second");
    void says(second, HOST, "host", "Ada");
    await settled();
    timeIsUp();
    expect(guest.status()).toMatchObject({ state: "connecting", hostProblem: "" });
    guest.room.leave("first");
    expect(guest.status().state).toBe("connecting");
    guest.room.leave("second");
    expect(guest.status()).toMatchObject({ state: "disconnected", hostProblem: "" });
    // The host itself may still come.
    const host = computer(HOST);
    joinRooms(guest.room, "me", host, "host");
    void says(host, HOST, "host", "Ada");
    await settled();
    expect(guest.status()).toMatchObject({ state: "connected", hostName: "Ada" });
  } finally {
    timers.mockRestore();
  }
});
