// Whose file it is: what is asked of a person goes to the computer that has
// proven to be theirs, and to another one only when the user agrees.

import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { Button, Text, Window } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { noteNativeRoom } from "../../sdk/net/internal/room-proof.ts";
import { consent } from "../../sdk/net/peer-keys.ts";
import * as rooms from "../../sdk/net/rooms.ts";
import { required } from "../../sdk/std/testing/required.ts";
import * as identity from "../../sdk/system/identity.ts";
import {
  decidedProof,
  FakeRoom,
} from "../../sdk/system/yorenet/internal/testing/fake-connections.ts";
import { buildBrowseView } from "./browse-window.ts";
import * as net from "./net.ts";
import * as partials from "./partials-db.ts";
import * as peers from "./peer-state.ts";
import {
  ACT_HELLO,
  ACT_HIT,
  ACT_LS_REQ,
  ACT_LS_RESP,
  ACT_SEARCH,
  ACT_XF_ERR,
  ACT_XF_REQ,
} from "./protocol.ts";
import * as settings from "./settings.ts";
import { createWireStore } from "./store.ts";
import * as transfer from "./transfer.ts";

const BOB = "b".repeat(64);
const EVE = "e".repeat(64);
let mocks: { mockRestore(): void }[] = [];
let proven: Map<string, string>;
let proof: ReturnType<typeof decidedProof>;
let native: FakeRoom;
let asked: string[];
let answer: boolean;
let store: ReturnType<typeof createWireStore>;
/** The kept parts on disk. */
let disk: Map<string, partials.WirePartialRecord>;

beforeEach(async () => {
  native = new FakeRoom();
  proven = new Map();
  proof = decidedProof(proven);
  asked = [];
  answer = false;
  disk = new Map();
  const end = native;
  const under = {
    makeAction: (name: string) => end.makeAction(name),
    onPeerJoin: (fn: (peerId: string) => void) => {
      end.onPeerJoin(fn);
    },
    onPeerLeave: (fn: (peerId: string) => void) => {
      end.onPeerLeave(fn);
    },
    getPeers: () => end.getPeers(),
    leave() {},
  };
  const room: unknown = Reflect.construct(rooms.Room, ["wire", under, "self"]);
  if (!(room instanceof rooms.Room)) throw new Error("no Room");
  noteNativeRoom(room, { native: under as never, app: "yore-wire", name: "wire", proof });
  const me = { pubkey: "a".repeat(64), screenName: "Me", profile: "" };
  mocks = [
    spyOn(rooms, "join").mockResolvedValue(room),
    spyOn(identity, "publicIdentity").mockResolvedValue(me),
    spyOn(identity, "currentIdentity").mockReturnValue(me),
    spyOn(partials, "put").mockImplementation((part) => {
      disk.set(part.reqId, part);
      return Promise.resolve();
    }),
    spyOn(partials, "get").mockImplementation((reqId) => Promise.resolve(disk.get(reqId) ?? null)),
    spyOn(partials, "remove").mockImplementation((reqId) => {
      disk.delete(reqId);
      return Promise.resolve();
    }),
    spyOn(net, "ping").mockResolvedValue(null),
    spyOn(settings, "getHotList").mockReturnValue([{ pubkey: BOB, screenName: "Bob" }]),
  ];
  await net.start();
  peers.askWith(
    consent(peers.linkOf, (peerId) => {
      asked.push(peerId);
      return Promise.resolve(answer);
    }),
  );
  store = createWireStore();
  store.bindSubscriptions();
  store.netReady.set(true);
});
afterEach(async () => {
  await transfer.cancelAll();
  await store.dispose();
  await net.stop();
  peers.reset();
  for (const mock of mocks) mock.mockRestore();
});

function hello(peerId: string, pubkey: string, screenName = "Bob"): void {
  native.join(peerId, {});
  native.receive(ACT_HELLO, { v: 1, pubkey, screenName, libCount: 3 }, peerId);
}
function proves(peerId: string, pubkey: string): void {
  proven.set(peerId, pubkey);
  proof.changed(peerId);
}
async function drain(): Promise<void> {
  for (let n = 0; n < 20; n++) await Promise.resolve();
}
const requests = () =>
  native.sent.filter(({ action }) => action === ACT_XF_REQ).map(({ to }) => to);
const row = () => required(store.transfers().downloads[0], "download");

test("the person's own computer is asked, whoever else goes by the same key", () => {
  hello("bob", BOB);
  proves("bob", BOB);
  hello("other", BOB);
  expect(store.contacts()[0]).toMatchObject({ online: true, unproven: "" });
  expect(store.downloadFrom(BOB, "song.mp3")).toBe(true);
  expect(requests()).toEqual(["bob"]);
  expect(asked).toEqual([]);
  // Nor can the other one end it, or answer it.
  native.receive(ACT_XF_ERR, { v: 1, reqId: row().reqId, error: "ENOENT" }, "other");
  transfer.handleIncomingChunk(new Uint8Array([1]), "other", {
    reqId: row().reqId,
    seq: 0,
    total: 2,
  });
  expect(row()).toMatchObject({ status: "transferring", bytesSent: 0 });
});

test("a computer without a proof is asked for nothing until the user agrees", async () => {
  hello("other", BOB);
  expect(store.contacts()[0]).toMatchObject({ online: true, unproven: "Unverified" });
  store.downloadFrom(BOB, "song.mp3");
  expect(row().status).toBe("proving");
  await drain();
  expect([asked, requests()]).toEqual([["other"], []]);
  expect(row()).toMatchObject({ status: "paused", errorCode: "EUNPROVEN" });

  answer = true;
  store.resumeDownload(row().reqId);
  await drain();
  expect([asked, requests()]).toEqual([["other", "other"], ["other"]]);
  expect(row()).toMatchObject({ status: "transferring", unproven: "Unverified" });
  // The yes was for that computer.
  store.downloadFrom(BOB, "second.mp3");
  expect([asked.length, requests()]).toEqual([2, ["other", "other"]]);
  hello("third", BOB);
  native.leave("other");
  answer = false;
  store.downloadFrom(BOB, "last.mp3");
  await drain();
  expect([asked[2], requests().length]).toEqual(["third", 2]);
});

test("a cancelled download is not asked for, whatever is answered later", async () => {
  hello("other", BOB);
  answer = true;
  store.downloadFrom(BOB, "song.mp3");
  store.cancelDownload(row().reqId);
  await drain();
  expect(requests()).toEqual([]);
  expect(row().status).toBe("cancelled");
});

test("a found file says when its user is not proven to be who they say", async () => {
  await store.runSearch("song");
  const query = required(
    native.sent.find(({ action }) => action === ACT_SEARCH),
    "search",
  );
  const { reqId } = query.data as { reqId: string };
  const hit = (peerId: string, fromPubkey: string) => {
    native.receive(
      ACT_HIT,
      {
        v: 1,
        reqId,
        fromPubkey,
        screenName: "Bob",
        files: [
          {
            path: `${peerId}.mp3`,
            name: "song.mp3",
            size: 3,
            kind: "audio",
            ext: "mp3",
            hash: "h",
            mime: "",
            meta: null,
          },
        ],
      },
      peerId,
    );
  };
  // It has proven a key, but another one than it says the file is from.
  hello("other", EVE, "Bob");
  proves("other", EVE);
  hit("other", BOB);
  expect(store.searchRows()[0]).toMatchObject({ sources: 1, unproven: "Unverified" });
  hello("bob", BOB);
  proves("bob", BOB);
  hit("bob", BOB);
  hit("other", BOB);
  expect(store.searchRows()[0]).toMatchObject({ sources: 1, peerId: "bob", unproven: "" });
});

interface Asked {
  reqId: string;
  offset?: number;
}
const lastRequest = () => {
  const { data, to } = required(
    native.sent.filter(({ action }) => action === ACT_XF_REQ).at(-1),
    "request",
  );
  return { ...(data as Asked), to };
};
const sends = (from: string, seq: number, total: number, ...bytes: number[]) => {
  transfer.handleIncomingChunk(new Uint8Array(bytes), from, {
    reqId: lastRequest().reqId,
    seq,
    total,
    done: seq === total - 1,
  });
};
const held = () => [...required(transfer.snapshot().downloads[0], "download").chunks.values()];
/** The computer it was asked of goes silent. */
function pause(): void {
  required(transfer.snapshot().downloads[0], "download").status = "paused";
}

test("a file goes on at the person's other computer, after its proof", () => {
  hello("bob", BOB);
  proves("bob", BOB);
  store.downloadFrom(BOB, "song.mp3");
  sends("bob", 0, 2, 1, 2);
  pause();
  native.leave("bob");
  hello("laptop", BOB);
  proves("laptop", BOB);
  const { reqId } = row();
  store.resumeDownload(reqId);
  expect(lastRequest()).toMatchObject({ to: "laptop", offset: 2 });
  // Each request numbers its chunks from 0.
  sends("laptop", 0, 2, 3);
  expect(held()).toEqual([new Uint8Array([1, 2]), new Uint8Array([3])]);
  expect(partials.put).not.toHaveBeenCalledWith(expect.objectContaining({ proven: false }));
});

test("chunks that an earlier request brings late are not part of the file", async () => {
  hello("bob", BOB);
  proves("bob", BOB);
  store.downloadFrom(BOB, "song.mp3");
  sends("bob", 0, 3, 1, 2);
  const { reqId } = lastRequest();
  pause();
  store.resumeDownload(reqId);
  const again = lastRequest();
  expect(again).toMatchObject({ to: "bob", offset: 2 });
  // The first request is taken back; what of it is still on its way is dropped.
  expect(native.sent).toContainEqual({
    action: ACT_XF_ERR,
    data: { v: 1, reqId, error: "ECANCELLED" },
    to: "bob",
  });
  for (const [seq, byte] of [
    [1, 3],
    [2, 4],
  ] as const)
    transfer.handleIncomingChunk(new Uint8Array([byte]), "bob", {
      reqId,
      seq,
      total: 3,
      done: seq === 2,
    });
  expect(held()).toEqual([new Uint8Array([1, 2])]);
  sends("bob", 0, 2, 3);
  expect(held()).toEqual([new Uint8Array([1, 2]), new Uint8Array([3])]);
  // The part on disk goes along to the new number.
  await drain();
  expect(partials.put).toHaveBeenCalledWith(
    expect.objectContaining({ reqId: again.reqId, receivedBytes: 2 }),
  );
  expect(partials.remove).toHaveBeenCalledWith(reqId);
});

test("a kept part stays on disk until all of it is written under the new number", async () => {
  hello("bob", BOB);
  proves("bob", BOB);
  store.downloadFrom(BOB, "song.mp3");
  const again = async () => {
    pause();
    store.resumeDownload(row().reqId);
    await drain();
  };
  // Eight chunks: that many are written at a time.
  const chunks = (count: number) => {
    for (let seq = 0; seq < count; seq++) sends("bob", seq, 99, seq);
  };
  chunks(8);
  await drain();
  const first = row().reqId;
  const put = required(spyOn(partials, "put").getMockImplementation(), "put");
  const warning = spyOn(console, "warn").mockImplementation(() => {});
  mocks.push(warning);
  const full = () => Promise.reject(new Error("ENOSPC"));
  spyOn(partials, "put").mockImplementation(full);
  await again();
  const second = row().reqId;
  await again();
  expect(new Set([first, second, row().reqId]).size).toBe(3);
  expect([...disk.keys()]).toEqual([first]);
  // Written, but not whole.
  spyOn(partials, "put").mockImplementation((part) =>
    put({ ...part, blob: part.blob.slice(0, 3) }),
  );
  chunks(8);
  await drain();
  expect([...disk.keys()]).toEqual([first, row().reqId]);
  spyOn(partials, "put").mockImplementation(put);
  await again();
  expect([...disk.entries()].map(([id, { blob }]) => [id, blob.size])).toEqual([[row().reqId, 16]]);
  // A download that is cancelled leaves nothing.
  spyOn(partials, "put").mockImplementation(full);
  await again();
  expect(disk.size).toBe(1);
  transfer.cancelDownload(row().reqId);
  await drain();
  expect(disk.size).toBe(0);
});

test("a file begins anew when it goes from an unproven computer to a proven one", async () => {
  hello("other", BOB);
  answer = true;
  store.downloadFrom(BOB, "song.mp3");
  await drain();
  sends("other", 0, 2, 1, 2);
  const first = row().reqId;
  pause();
  // The same computer goes on, while it is on the same connection.
  store.resumeDownload(first);
  expect(lastRequest()).toMatchObject({ to: "other", offset: 2 });
  const second = row().reqId;
  pause();
  hello("bob", BOB);
  proves("bob", BOB);
  store.resumeDownload(second);
  const again = lastRequest();
  expect(again).toMatchObject({ to: "bob" });
  expect(again.offset).toBeUndefined();
  expect(new Set([first, second, again.reqId]).size).toBe(3);
  expect([store.transfers().downloads.length, held()]).toEqual([1, []]);
  await drain();
  expect(partials.remove).toHaveBeenCalledWith(first);
  expect(partials.remove).toHaveBeenCalledWith(second);
});

test("a kept part whose computer had proven nothing is not gone on with", async () => {
  const kept = (reqId: string, proven: boolean) => ({
    reqId,
    peerPubkey: BOB,
    proven,
    peerScreenName: "Bob",
    sourcePath: "song.mp3",
    name: "song.mp3",
    hash: "",
    expectedSize: 4,
    receivedBytes: 2,
    blob: new Blob([new Uint8Array([1, 2])]),
    updatedAt: 1,
  });
  mocks.push(spyOn(partials, "all").mockResolvedValue([kept("sure", true), kept("not", false)]));
  await transfer.restoreFromIdb();
  hello("bob", BOB);
  proves("bob", BOB);
  store.resumeDownload("sure");
  expect(lastRequest()).toMatchObject({ to: "bob", offset: 2 });
  store.resumeDownload("not");
  expect(lastRequest().offset).toBeUndefined();
  expect(lastRequest().reqId).not.toBe("not");
});

test("a yes ends with the connection, and so does what is taken from it", async () => {
  hello("other", BOB);
  answer = true;
  store.downloadFrom(BOB, "song.mp3");
  await drain();
  sends("other", 0, 9, 1);
  // Another computer under the same peer id.
  proof.replaced("other");
  sends("other", 1, 9, 2);
  native.receive(ACT_XF_ERR, { v: 1, reqId: row().reqId, error: "ENOENT" }, "other");
  expect([row().status, held()]).toEqual(["transferring", [new Uint8Array([1])]]);
  answer = false;
  store.downloadFrom(BOB, "second.mp3");
  await drain();
  expect([asked, requests()]).toEqual([["other", "other"], ["other"]]);
});

test("a folder is asked for after the proof, and again of whoever is behind the key then", async () => {
  const host = recordingEnvironment();
  const box = { left: 0, top: 0, width: 80, height: 24, right: 80, bottom: 24 };
  const command = host.renderer.command.bind(host.renderer);
  host.renderer.command = (tree, what) =>
    what.type === "measure" ? { type: "rect", rect: box } : command(tree, what);
  const window = new Window({ frame: { name: "wire-browse" } });
  host.environment.mount(window);
  const nodes = (node: WidgetNode): WidgetNode[] => [node, ...node.childNodes.flatMap(nodes)];
  const shows = (text: string) =>
    nodes(window).some((node) => node instanceof Text && node.getText() === text);
  const listings = () => native.sent.filter(({ action }) => action === ACT_LS_REQ);
  const answers = (from: string, name: string) => {
    const { reqId } = required(listings().at(-1), "listing").data as Asked;
    native.receive(
      ACT_LS_RESP,
      { v: 1, reqId, path: "/", entries: [{ name, kind: "folder" }] },
      from,
    );
  };
  hello("other", BOB);
  const view = buildBrowseView(window, BOB);
  try {
    expect([shows("Checking…"), listings()]).toEqual([true, []]);
    await drain();
    expect([asked, listings(), shows("Unverified.")]).toEqual([["other"], [], true]);
    answer = true;
    const { id } = required(
      nodes(window).find(
        (node): node is Button => node instanceof Button && node.getText() === "Try Again",
      ),
      "Try Again",
    );
    host.renderer.emit({
      type: "press",
      id,
      button: 0,
      clientX: 4,
      clientY: 4,
      clickCount: 1,
      bounds: box,
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
    await drain();
    expect(listings().map(({ to }) => to)).toEqual(["other"]);
    answers("other", "of the other");
    await drain();
    expect(shows("of the other")).toBe(true);

    // The person comes: their files are shown, whoever's were before.
    hello("bob", BOB);
    proves("bob", BOB);
    expect(shows("of the other")).toBe(false);
    await drain();
    expect(listings().map(({ to }) => to)).toEqual(["other", "bob"]);
    answers("other", "from the wrong one");
    answers("bob", "of bob");
    await drain();
    expect([shows("from the wrong one"), shows("of bob")]).toEqual([false, true]);

    // Gone, and only the other one is left, on a new connection: nobody is asked.
    proof.replaced("other");
    native.leave("bob");
    await drain();
    expect([shows("of bob"), shows("Unverified.")]).toEqual([false, true]);
    expect([listings().length, asked.length]).toEqual([2, 2]);
  } finally {
    view.dispose();
    window.dispose();
    host.environment.dispose();
  }
});
