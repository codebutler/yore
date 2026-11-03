import { expect, spyOn, test } from "bun:test";
import { generateKeypair } from "../../../system/identity/internal/keys.ts";
import { bindStorageHost, type KeyValueStorage } from "../../../platform/storage-host.ts";
import { sign } from "./protocol.ts";
import { sealRoomPayload } from "./room-records.ts";
import { handlePresence } from "./rooms.ts";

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
