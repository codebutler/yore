import { expect, spyOn, test } from "bun:test";
import { joinChatRoom, getJoinedRoom, listJoinedRooms, leaveChatRoom } from "./room-transport.ts";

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
    for (const slug of listJoinedRooms()) leaveChatRoom(slug);
  }
});

test("async room subscribers keep delivery order and report the original rejection", async () => {
  const receivers = new Map<string, (payload: unknown, peerId: string) => void>();
  const localDriver = {
    ...driver,
    joinRoom(config: Record<string, string>, name: string) {
      const room = driver.joinRoom(config, name);
      return {
        ...room,
        makeAction<T>(action: string): ReturnType<typeof room.makeAction<T>> {
          return [
            async () => {},
            (receive) => {
              receivers.set(action, (payload, peerId) => {
                receive(payload as T, peerId);
              });
            },
          ];
        },
      };
    },
  };
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const pending = Promise.withResolvers<undefined>();
  const error = new Error("receiver failed");
  const order: string[] = [];
  try {
    const entry = await joinChatRoom("async-receivers", undefined, localDriver);
    entry.actions.recvChat(async () => {
      order.push("first");
      await pending.promise;
    });
    entry.actions.recvChat(() => {
      order.push("second");
    });
    const receive = receivers.get("chat");
    if (!receive) throw new Error("Chat receiver was not installed");
    receive({ text: "hello" }, "peer");
    expect(order).toEqual(["first", "second"]);
    expect(logged).not.toHaveBeenCalled();
    pending.reject(error);
    await pending.promise.catch(() => {});
    await Promise.resolve();
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith("[Buzz] room recv handler threw:", error);
  } finally {
    logged.mockRestore();
    for (const slug of listJoinedRooms()) leaveChatRoom(slug);
  }
});
