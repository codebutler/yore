import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { isInRoom, installRoomStateForTest, leaveRoom } from "./rooms.ts";
import { joinChatRoom, leaveAllChatRooms } from "./room-transport.ts";

test("leaving after YoreNet disconnect stops presence and releases the private transport", async () => {
  const slug = "disconnected-room";
  let transportLeaves = 0;
  let presenceStops = 0;
  let goodbyeSends = 0;
  const driver = {
    ensureOnline: async () => {},
    joinRoom: () => ({
      leave: () => {
        transportLeaves++;
      },
      makeAction: <T>() =>
        [
          (_payload: T, _target?: string) => {
            return fixturePromise(() => {
              goodbyeSends++;
            });
          },
          (_fn: (payload: T, peerId: string) => void) => {},
        ] as [
          (payload: T, target?: string) => Promise<void>,
          (fn: (payload: T, peerId: string) => void) => void,
        ],
      onPeerJoin: (_fn: (peerId: string) => void) => {},
      onPeerLeave: (_fn: (peerId: string) => void) => {},
    }),
  };
  const entry = await joinChatRoom(
    slug,
    {
      transportName: "yore-buzz-private-disconnected-test",
      signalSecret: "test-signal",
    },
    driver,
  );
  const state = {
    slug,
    entry,
    password: "test-password",
    peerSyncTimers: new Map(),
    presence: {
      stop: () => {
        presenceStops++;
      },
    },
  } as unknown as Parameters<typeof installRoomStateForTest>[0];
  installRoomStateForTest(state);
  try {
    // No network host is bound in this headless test: selfPeerId() throws
    // exactly as it does after fabric.disconnect().
    {
      expect(leaveRoom(slug)).resolves.toBeUndefined();
      await Promise.resolve();
    }
    expect(isInRoom(slug)).toBe(false);
    expect(presenceStops).toBe(1);
    expect(transportLeaves).toBe(1);
    expect(entry.refs).toBe(0);
    expect(goodbyeSends).toBe(0);
  } finally {
    if (isInRoom(slug)) await leaveRoom(slug);
    leaveAllChatRooms();
  }
});
