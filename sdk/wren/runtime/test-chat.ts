// An in-memory chat for tests: Chat.join / send / members / topic / history
// with no YoreNet. Every program made from one hub is a user on the same
// fake network, so two test runs sharing a hub chat with each other the way
// two desktops in one room would. The first to join a room founds it (and
// may set its topic and kick). Delivery is on a microtask. Not imported by
// app code.

import { implement, stub } from "../bindings/define.ts";
import { Chat } from "../generated/net/chat/Chat.ts";
import { ChatRoom } from "../generated/net/chat/ChatRoom.ts";
import { bindings as chatBindings } from "../generated/net/chat/host.ts";
import type { ChatLine, ChatMember } from "../../net/chat.ts";

type Fire<A> = (args: { e: A }) => void;
type Bare = (args: { e: Record<string, never> }) => void;

interface User {
  readonly me: ChatMember;
  readonly message: Fire<ChatLine>[];
  readonly join: Fire<ChatMember>[];
  readonly leave: Fire<ChatMember>[];
  readonly members: Bare[];
  readonly topic: Fire<{ text: string; setter: string | null }>[];
  joined: boolean;
}

interface Room {
  readonly lines: ChatLine[];
  readonly users: User[];
  founder: string | null;
  topic: string;
}

/** One fake chat network. */
export interface TestChatHub {
  /** The Chat binding for one user on this network. */
  user(me: ChatMember): ReturnType<typeof stub<typeof Chat>>;
  /** Empties every room, its lines and its users' handlers (between tests). */
  reset(): void;
}

export function createTestChatHub(): TestChatHub {
  const rooms = new Map<string, Room>();
  let seq = 0;
  const later = (fn: () => void) => queueMicrotask(fn);
  const real = chatBindings.find((b) => b.desc === Chat)!.impl as ReturnType<
    typeof stub<typeof Chat>
  >["impl"];
  const slug = (name: string) =>
    name
      .toLowerCase()
      .replace(/^#+/, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");

  function handle(room: Room, user: User) {
    const others = () => room.users.filter((u) => u !== user && u.joined);
    const say = (text: string, action: boolean, local: boolean) => {
      if (!user.joined) return;
      seq += 1;
      const said: ChatLine = {
        msgId: `line-${seq}`,
        from: user.me.pubkey,
        screenName: user.me.screenName,
        text,
        action,
        style: null,
        ts: seq,
        fromSelf: false,
        local,
      };
      room.lines.push(said);
      const to = local ? [user] : room.users.filter((u) => u.joined);
      for (const u of to)
        for (const fire of u.message) later(() => fire({ e: { ...said, fromSelf: u === user } }));
    };
    const isOp = (pubkey: string) => room.founder === pubkey;
    return implement(ChatRoom, {
      props: {
        name: { get: () => [...rooms].find(([, r]) => r === room)![0] },
        joined: { get: () => user.joined },
        topic: { get: () => room.topic },
        founder: { get: () => room.founder },
        isPrivate: { get: () => false },
      },
      methods: {
        members: () => others().map((u) => u.me),
        isOp: ({ pubkey }) => isOp(pubkey),
        history: ({ limit }) =>
          room.lines.slice(-(limit ?? 200)).map((l) => ({
            ...l,
            fromSelf: l.from === user.me.pubkey,
          })),
        send: ({ text, options }) => say(text, options?.action === true, false),
        echo: ({ text }) => say(text, false, true),
        setTopic: ({ text }) => {
          if (!isOp(user.me.pubkey)) return false;
          room.topic = text;
          for (const u of room.users)
            for (const fire of u.topic) later(() => fire({ e: { text, setter: user.me.pubkey } }));
          return true;
        },
        kick: ({ pubkey }) => isOp(user.me.pubkey) && pubkey !== user.me.pubkey,
        leave: () => {
          if (!user.joined) return;
          user.joined = false;
          for (const u of others()) {
            for (const fire of u.leave) later(() => fire({ e: user.me }));
            for (const fire of u.members) later(() => fire({ e: {} }));
          }
        },
      },
      events: {
        Message: (fire) => void user.message.push(fire),
        Join: (fire) => void user.join.push(fire),
        Leave: (fire) => void user.leave.push(fire),
        MembersChange: (fire) => void user.members.push(fire),
        Topic: (fire) => void user.topic.push(fire),
        Kick: () => {},
        Kicked: () => {},
        History: () => {},
      },
    });
  }

  return {
    reset() {
      rooms.clear();
      seq = 0;
    },
    user(me) {
      return stub(Chat, {
        ...real,
        join: ({ name }) => {
          const key = slug(name);
          if (!key) throw new Error(`Chat.join: "${name}" is not a room name.`);
          const room =
            rooms.get(key) ??
            rooms.set(key, { lines: [], users: [], founder: null, topic: "" }).get(key)!;
          room.founder ??= me.pubkey;
          const user: User = {
            me,
            message: [],
            join: [],
            leave: [],
            members: [],
            topic: [],
            joined: true,
          };
          for (const u of room.users.filter((x) => x.joined)) {
            for (const fire of u.join) later(() => fire({ e: me }));
            for (const fire of u.members) later(() => fire({ e: {} }));
          }
          room.users.push(user);
          return handle(room, user);
        },
        rooms: () =>
          [...rooms]
            .filter(([, r]) => r.users.some((u) => u.joined && u.me.pubkey === me.pubkey))
            .map(([k]) => k),
      });
    },
  };
}
