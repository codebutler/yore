// Who is asked when somebody is busy, and who is told: the computer that has
// proven to be the person's. The room and the proofs are the test's own.

import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { noteNativeRoom } from "../../../net/internal/room-proof.ts";
import * as chat from "../../../net/chat/store.ts";
import * as rooms from "../../../net/rooms.ts";
import { required } from "../../../std/testing/required.ts";
import * as identity from "../../../system/identity.ts";
import * as prefs from "../../../system/prefs.ts";
import { storage } from "../../../system/prefs/app-state.ts";
import {
  decidedProof,
  FakeRoom,
} from "../../../system/yorenet/internal/testing/fake-connections.ts";
import { createFreeBusy } from "./free-busy.ts";
import { QUARTER_MS, type Audience, type Reply, type Request } from "./free-busy-protocol.ts";

const ME = "a".repeat(64);
const BOB = "b".repeat(64);
const SIG = "0".repeat(128);
const start = Math.floor(Date.now() / QUARTER_MS) * QUARTER_MS;
const end = start + 4 * QUARTER_MS;

let native: FakeRoom;
let proven: Map<string, string>;
let proof: ReturnType<typeof decidedProof>;
let audience: Audience;
let mocks: { mockRestore(): void }[];
let signing: () => void;
let calendar: ReturnType<typeof createFreeBusy>;

beforeEach(() => {
  native = new FakeRoom();
  proven = new Map();
  proof = decidedProof(proven);
  audience = "met";
  signing = () => {};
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
  const room: unknown = Reflect.construct(rooms.Room, ["free-busy", under, "self"]);
  if (!(room instanceof rooms.Room)) throw new Error("no Room");
  noteNativeRoom(room, { native: under as never, app: "yore-calendar", name: "free-busy", proof });
  mocks = [
    spyOn(storage, "get").mockReturnValue(null),
    spyOn(rooms, "join").mockResolvedValue(room),
    spyOn(identity, "publicIdentity").mockResolvedValue({
      pubkey: ME,
      screenName: "Me",
      profile: "",
    }),
    spyOn(identity, "sign").mockImplementation(() => {
      signing();
      return Promise.resolve(SIG);
    }),
    // Whoever passes a message on passes on its signature, which stays right.
    spyOn(identity, "verify").mockResolvedValue(true),
    spyOn(prefs, "getAppValue").mockReturnValue(undefined),
    spyOn(prefs, "setAppValue").mockImplementation(() => {}),
    spyOn(chat, "allBuddies").mockResolvedValue([
      { pubkey: BOB, screenName: "Bob", addedTs: 1, notes: "", blocked: false },
    ]),
  ];
  calendar = createFreeBusy({ getEvents: () => [], audience: () => audience });
  calendar.start();
});
afterEach(() => {
  calendar.stop();
  for (const mock of mocks) mock.mockRestore();
});

const settled = () => Bun.sleep(5);
const comes = (peerId: string) => {
  native.join(peerId, {});
  native.receive("hello", { v: 1, pubkey: BOB, peerId, sig: SIG }, peerId);
};
const proves = (peerId: string) => {
  proven.set(peerId, BOB);
  proof.changed(peerId);
};
const sent = (type: "req" | "reply") =>
  native.sent
    .filter(({ action, data }) => action === "fb" && (data as { type?: string }).type === type)
    .map(({ data, to }) => ({ to, data: data as Pick<Request, "id"> & Pick<Reply, "status"> }));
let asks = 0;
const isAsked = (from: string) => {
  const request: Request = {
    v: 1,
    type: "req",
    id: (++asks).toString(16).padStart(16, "0"),
    from: BOB,
    peerId: from,
    to: ME,
    start,
    end,
    ts: Date.now(),
    sig: SIG,
  };
  native.receive("fb", request, from);
};

test("somebody's computer is asked once it has proven to be theirs, and no other", async () => {
  const answers = calendar.ask([BOB], start, end);
  await settled();
  comes("between");
  await settled();
  expect(sent("req")).toEqual([]);
  comes("bob");
  proves("bob");
  // One that only says so comes later, and changes nothing.
  comes("another");
  await settled();
  const asked = sent("req");
  expect(asked.map(({ to }) => to)).toEqual(["bob"]);
  const reply: Reply = {
    v: 1,
    type: "reply",
    re: required(asked[0], "request").data.id,
    from: BOB,
    peerId: "bob",
    to: ME,
    start,
    end,
    status: "ok",
    busy: [[start, start + QUARTER_MS]],
    ts: Date.now(),
    sig: SIG,
  };
  native.receive("fb", reply, "bob");
  expect((await answers)[BOB]).toMatchObject({ status: "ok", busy: reply.busy });
});

test("a computer whose proof ends while the request is signed is not asked", async () => {
  const answers = calendar.ask([BOB], start, end);
  await settled();
  comes("bob");
  signing = () => proven.delete("bob");
  proves("bob");
  expect(await answers).toEqual({
    [BOB]: { status: "no-answer", busy: [], why: "Unverified" },
  });
  expect(sent("req")).toEqual([]);
});

test("a computer that has just come online gets the time to prove itself, or says why not", async () => {
  calendar.stop();
  calendar = createFreeBusy({ getEvents: () => [], audience: () => audience, answerMs: 20 });
  calendar.start();
  let standing: ReturnType<typeof proof.standing> = "waiting";
  proof.standing = () => standing;
  const answers = calendar.ask([BOB], start, end);
  let isAnswered = false;
  void answers.then(() => (isAnswered = true));
  await settled();
  comes("bob");
  await Bun.sleep(40);
  expect(isAnswered).toBe(false);
  standing = "old";
  proof.changed("bob");
  expect(await answers).toEqual({
    [BOB]: { status: "no-answer", busy: [], why: "Needs a newer Yore" },
  });
  // Nobody there is nobody waited for.
  native.leave("bob");
  expect(await calendar.ask([BOB], start, end)).toMatchObject({ [BOB]: { status: "no-answer" } });
});

test("busy times are told to the computer of whoever may see them", async () => {
  void calendar.ask([BOB], start, end);
  await settled();
  comes("between");
  isAsked("between");
  await settled();
  expect(sent("reply")).toEqual([]);
  comes("bob");
  proves("bob");
  isAsked("bob");
  await settled();
  expect(sent("reply").map(({ to, data }) => [to, data.status])).toEqual([["bob", "ok"]]);
  signing = () => proven.delete("bob");
  isAsked("bob");
  await settled();
  expect(sent("reply")).toHaveLength(1);
  // Nor when they may be shown to nobody by then.
  proves("bob");
  signing = () => (audience = "nobody");
  isAsked("bob");
  await settled();
  expect(sent("reply")).toHaveLength(1);
  // What anyone may see needs no proof.
  signing = () => {};
  audience = "anyone";
  isAsked("between");
  await settled();
  expect(sent("reply").map(({ to }) => to)).toEqual(["bob", "between"]);
});
