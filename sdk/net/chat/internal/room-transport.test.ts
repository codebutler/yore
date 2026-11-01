import { expect, test } from "bun:test";
import {
  joinChatRoom,
  getJoinedRoom,
  listJoinedRooms,
  leaveChatRoom,
  leaveAllChatRooms,
} from "./room-transport.ts";

const joins: { config: Record<string, string>; name: string; left: boolean }[] = [];
const driver = {
  ensureOnline: async () => {},
  joinRoom(config: Record<string, string>, name: string) {
    const join = { config, name, left: false };
    joins.push(join);
    return {
      leave: () => {
        join.left = true;
      },
      makeAction: <T>() =>
        [
          async (_payload: T, _target?: string) => {},
          (_fn: (payload: T, peerId: string) => void) => {},
        ] as [
          (payload: T, target?: string) => Promise<void>,
          (fn: (payload: T, peerId: string) => void) => void,
        ],
      onPeerJoin: (_fn: (peerId: string) => void) => {},
      onPeerLeave: (_fn: (peerId: string) => void) => {},
    };
  },
};

test("public and private transports of one slug remain separate; bridge sees public only", async () => {
  try {
    const privateRoom = await joinChatRoom(
      "foo",
      {
        transportName: "yore-buzz-private-abc",
        signalSecret: "signal",
      },
      driver,
    );
    expect(getJoinedRoom("foo")).toBeUndefined();
    expect(listJoinedRooms()).toEqual([]);
    const publicRoom = await joinChatRoom("foo", undefined, driver);
    expect(publicRoom).not.toBe(privateRoom);
    expect(getJoinedRoom("foo")).toBe(publicRoom);
    expect(listJoinedRooms()).toEqual(["foo"]);
    expect(joins.map((join) => [join.name, join.config.password])).toEqual([
      ["yore-buzz-private-abc", "signal"],
      ["yore-buzz-room-foo", undefined],
    ]);
    leaveChatRoom("foo", privateRoom.transportName);
    expect(joins[0].left).toBe(true);
    expect(getJoinedRoom("foo")).toBe(publicRoom);
  } finally {
    leaveAllChatRooms();
  }
});
