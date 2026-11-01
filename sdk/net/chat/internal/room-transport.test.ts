import { expect, mock, test } from "bun:test";

const joins: { config: Record<string, string>; name: string; left: boolean }[] = [];
mock.module("../../../system/yorenet.ts", () => ({ ensureOnline: async () => {} }));
mock.module("../../../system/yorenet/internal/fabric.ts", () => ({
  getTrystero: () => ({
    joinRoom(config: Record<string, string>, name: string) {
      const join = { config, name, left: false };
      joins.push(join);
      return {
        leave: () => {
          join.left = true;
        },
        makeAction: () => [async () => {}, () => {}],
        onPeerJoin: () => {},
        onPeerLeave: () => {},
      };
    },
  }),
}));

test("public and private transports of one slug remain separate; bridge sees public only", async () => {
  const { joinChatRoom, getJoinedRoom, listJoinedRooms, leaveChatRoom, leaveAllChatRooms } =
    await import("./room-transport.ts");
  try {
    const privateRoom = await joinChatRoom("foo", {
      transportName: "yore-buzz-private-abc",
      signalSecret: "signal",
    });
    expect(getJoinedRoom("foo")).toBeUndefined();
    expect(listJoinedRooms()).toEqual([]);
    const publicRoom = await joinChatRoom("foo");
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
