import { expect, spyOn, test } from "bun:test";
import { generateKeypair } from "../../../system/identity/internal/keys.ts";
import { bindStorageHost, type KeyValueStorage } from "../../../platform/storage-host.ts";
import { sign } from "./protocol.ts";
import { sealRoomPayload } from "./room-records.ts";
import * as roster from "../../../system/presence/internal/roster.ts";
import type { RoomProof } from "../../../system/yorenet/internal/peer-proof.ts";
import { decidedProof } from "../../../system/yorenet/internal/testing/fake-connections.ts";
import { handlePresence, membersToShow, unprovenMember } from "./rooms.ts";

test("room handler rejects a replay delivered by another peer without adding a member", async () => {
  const local: KeyValueStorage = {
    get: (key) => (key === "yore.chat.roomAuthDebug" ? "1" : null),
    set: () => {},
    delete: () => {},
    clear: () => {},
    entries: () => [],
  };
  const release = bindStorageHost({ local, session: local, onLocalChange: () => () => {} });
  const info = spyOn(console, "info").mockImplementation(() => {});
  try {
    const key = generateKeypair();
    const inner = {
      pubkey: key.nostrPubkey,
      screenName: "Bob",
      ts: Date.now(),
      room: "replay-test",
      peerId: "bob-transport-peer",
      presenceVersion: 3 as const,
    };
    const signed = { ...inner, sig: await sign(inner, key.nostrPrivKey) };
    const envelope = await sealRoomPayload(signed, "room-password", "replay-test", "presence");
    const members = new Map();
    const events: string[] = [];
    const state = {
      slug: "replay-test",
      password: "room-password",
      members,
      listeners: new Set([(event: string) => events.push(event)]),
    } as unknown as Parameters<typeof handlePresence>[0];
    await handlePresence(state, envelope, "attacker-transport-peer");
    expect(members.size).toBe(0);
    expect(events).toEqual([]);
    expect(
      info.mock.calls.some(
        (call) =>
          call[0] === "[chat-room-auth]" &&
          call[1] === "reject" &&
          (call[2] as { reason?: string }).reason === "wrong-peer",
      ),
    ).toBe(true);
  } finally {
    info.mockRestore();
    release();
  }
});

test("a member is marked whose computer has proven to be neither theirs nor their host's", () => {
  const hosts = spyOn(roster, "isAtComputer").mockImplementation(
    (pubkey, computer) => pubkey === "guest" && computer === "host",
  );
  try {
    const keys = new Map([
      ["ann-1", "ann"],
      ["host-1", "host"],
    ]);
    const decided = decidedProof(keys);
    const proof = {
      ...decided,
      standing: (peerId: string) =>
        peerId === "new-1" ? "waiting" : peerId === "old-1" ? "old" : decided.standing(peerId),
    } as RoomProof;
    const state = { entry: { proof } } as unknown as Parameters<typeof unprovenMember>[0];
    const said = (peerId: string, pubkey: string) => unprovenMember(state, peerId, pubkey);
    expect(said("ann-1", "ann")).toBe("");
    expect(said("host-1", "guest")).toBe("");
    expect(said("new-1", "ann")).toBe("");
    expect(said("other-1", "ann")).toBe("Unverified");
    // A proof of another key is none of this one's, nor of another desktop's guest.
    expect(said("host-1", "ann")).toBe("Unverified");
    expect(said("ann-1", "guest")).toBe("Unverified");
    expect(said("old-1", "ann")).toBe("Needs a newer Yore");
  } finally {
    hosts.mockRestore();
  }
});

test("of two who go by one key the proven one is shown, or one while neither is", () => {
  const keys = new Map<string, string>();
  const decided = decidedProof(keys);
  const failed = new Set<string>();
  const proof = {
    ...decided,
    standing: (peerId: string) =>
      keys.has(peerId) ? "proven" : failed.has(peerId) ? "failed" : "waiting",
  } as RoomProof;
  const state = {
    entry: { proof },
    members: new Map(
      ["first", "second"].map((peerId) => [peerId, { pubkey: "ann", screenName: peerId, ts: 1 }]),
    ),
  } as unknown as Parameters<typeof membersToShow>[0];
  const shown = () => membersToShow(state).map((m) => [m.screenName, m.unproven]);

  expect(shown()).toEqual([["first", ""]]);
  keys.set("second", "ann");
  expect(shown()).toEqual([["second", ""]]);
  failed.add("first");
  expect(shown()).toEqual([["second", ""]]);
  // Two computers of one person are both theirs.
  keys.set("first", "ann");
  expect(shown()).toHaveLength(2);
  keys.clear();
  failed.clear();
  failed.add("first");
  expect(shown()).toEqual([["second", ""]]);
  failed.add("second");
  expect(shown()).toEqual([
    ["first", "Unverified"],
    ["second", "Unverified"],
  ]);
});
