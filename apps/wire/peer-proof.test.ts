// Whose file it is: what is asked of a person goes to the computer that has
// proven to be theirs, and to another one only when the user agrees.

import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { noteNativeRoom } from "../../sdk/net/internal/room-proof.ts";
import { consent } from "../../sdk/net/peer-keys.ts";
import * as rooms from "../../sdk/net/rooms.ts";
import { required } from "../../sdk/std/testing/required.ts";
import * as identity from "../../sdk/system/identity.ts";
import {
  decidedProof,
  FakeRoom,
} from "../../sdk/system/yorenet/internal/testing/fake-connections.ts";
import * as net from "./net.ts";
import * as partials from "./partials-db.ts";
import * as peers from "./peer-state.ts";
import { ACT_HELLO, ACT_HIT, ACT_SEARCH, ACT_XF_ERR, ACT_XF_REQ } from "./protocol.ts";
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

beforeEach(async () => {
  native = new FakeRoom();
  proven = new Map();
  proof = decidedProof(proven);
  asked = [];
  answer = false;
  const room: unknown = Reflect.construct(rooms.Room, [
    "wire",
    Object.assign(native, { leave() {} }),
    "self",
  ]);
  if (!(room instanceof rooms.Room)) throw new Error("no Room");
  noteNativeRoom(room, { native: native as never, app: "yore-wire", name: "wire", proof });
  const me = { pubkey: "a".repeat(64), screenName: "Me", profile: "" };
  mocks = [
    spyOn(rooms, "join").mockResolvedValue(room),
    spyOn(identity, "publicIdentity").mockResolvedValue(me),
    spyOn(identity, "currentIdentity").mockReturnValue(me),
    spyOn(partials, "put").mockResolvedValue(undefined),
    spyOn(partials, "remove").mockResolvedValue(undefined),
    spyOn(settings, "getHotList").mockReturnValue([{ pubkey: BOB, screenName: "Bob" }]),
  ];
  await net.start();
  peers.askWith(
    consent((peerId) => {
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
