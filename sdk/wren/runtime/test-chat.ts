import { defined } from "../invariants.ts";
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
import type { ChatLine, ChatMember, ChatSendOptions } from "../../net/chat.ts";
import { createDelivery } from "./test-delivery.ts";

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

/** Someone in a room, driven from TypeScript (a test's FakeNet.chat). */
export interface TestChatVisitor {
  readonly me: ChatMember;
  readonly joined: boolean;
  send(text: string, options: ChatSendOptions): void;
  /** Sets the topic as an operator would (a visitor never founds a room,
   *  so the program keeps its op). */
  setTopic(text: string): void;
  leave(): void;
}

/** One fake chat network. */
export interface TestChatHub {
  /** The Chat binding for one user on this network. */
  user(me: ChatMember): ReturnType<typeof stub<typeof Chat>>;
  /** `me` joins the room (named as Chat.join names it) with no program
   *  behind them; already in it, the same visitor. */
  visit(room: string, me: ChatMember): TestChatVisitor;
  /** Every line said in the room, oldest first ([] for no such room). */
  lines(room: string): readonly ChatLine[];
  /** Everyone in the room now, in the order they joined. */
  members(room: string): readonly ChatMember[];
  /** The room's topic ("" when none). */
  topic(room: string): string;
  /** Resolves once every line, join, leave and topic set off so far has
   *  been delivered. */
  drain(): Promise<boolean>;
  /** How many deliveries were ever queued. */
  deliveries(): number;
  /** Empties every room, its lines and its users' handlers (between tests). */
  reset(): void;
}

export function createTestChatHub(): TestChatHub {
  const rooms = new Map<string, Room>();
  let seq = 0;
  const delivery = createDelivery();
  const later = delivery.later;
  const real = defined(
    chatBindings.find((b) => b.desc === Chat),
    "chatBindings.find((b) => b.desc === Chat) must exist",
  ).impl as ReturnType<typeof stub<typeof Chat>>["impl"];
  const slug = (name: string) =>
    name
      .toLowerCase()
      .replace(/^#+/, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");

  const othersOf = (room: Room, user: User) => room.users.filter((u) => u !== user && u.joined);
  function sayAs(room: Room, user: User, text: string, action: boolean, local: boolean) {
    if (!user.joined) return;
    seq += 1;
    const said: ChatLine = {
      msgId: `line-${String(seq)}`,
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
      for (const fire of u.message)
        later(() => {
          fire({ e: { ...said, fromSelf: u === user } });
        });
  }
  function topicAs(room: Room, user: User, text: string) {
    room.topic = text;
    for (const u of room.users)
      for (const fire of u.topic)
        later(() => {
          fire({ e: { text, setter: user.me.pubkey } });
        });
  }
  function leaveAs(room: Room, user: User) {
    if (!user.joined) return;
    user.joined = false;
    for (const u of othersOf(room, user)) {
      for (const fire of u.leave)
        later(() => {
          fire({ e: user.me });
        });
      for (const fire of u.members)
        later(() => {
          fire({ e: {} });
        });
    }
  }
  function enter(name: string, me: ChatMember, founds: boolean): { room: Room; user: User } {
    const key = slug(name);
    if (!key) throw new Error(`Chat.join: "${name}" is not a room name.`);
    const room =
      rooms.get(key) ??
      defined(
        rooms.set(key, { lines: [], users: [], founder: null, topic: "" }).get(key),
        'rooms.set(key, { lines: [], users: [], founder: null, topic: "" }).get(key) must exist',
      );
    if (founds) room.founder ??= me.pubkey;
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
      for (const fire of u.join)
        later(() => {
          fire({ e: me });
        });
      for (const fire of u.members)
        later(() => {
          fire({ e: {} });
        });
    }
    room.users.push(user);
    return { room, user };
  }

  function handle(room: Room, user: User) {
    const others = () => othersOf(room, user);
    const say = (text: string, action: boolean, local: boolean) => {
      sayAs(room, user, text, action, local);
    };
    const isOp = (pubkey: string) => room.founder === pubkey;
    return implement(ChatRoom, {
      props: {
        name: {
          get: () =>
            defined(
              [...rooms].find(([, r]) => r === room),
              "[...rooms].find(([, r]) => r === room) must exist",
            )[0],
        },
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
        send: ({ text, options }) => {
          say(text, options?.action === true, false);
        },
        echo: ({ text }) => {
          say(text, false, true);
        },
        setTopic: ({ text }) => {
          if (!isOp(user.me.pubkey)) return false;
          if (text == null) throw new Error("Invalid system signature field");
          topicAs(room, user, text);
          return true;
        },
        kick: ({ pubkey }) => isOp(user.me.pubkey) && pubkey !== user.me.pubkey,
        leave: () => {
          leaveAs(room, user);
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
    drain: delivery.drain,
    deliveries: delivery.count,
    visit(name, me) {
      const there = rooms.get(slug(name))?.users.find((u) => u.joined && u.me.pubkey === me.pubkey);
      const { room, user } = there
        ? { room: defined(rooms.get(slug(name)), "rooms.get(slug(name)) must exist"), user: there }
        : enter(name, me, false);
      return {
        me,
        get joined() {
          return user.joined;
        },
        send: (text, options) => {
          sayAs(room, user, text, options.action === true, false);
        },
        setTopic: (text) => {
          topicAs(room, user, text);
        },
        leave: () => {
          leaveAs(room, user);
        },
      };
    },
    lines: (name) => rooms.get(slug(name))?.lines ?? [],
    members: (name) =>
      rooms
        .get(slug(name))
        ?.users.filter((u) => u.joined)
        .map((u) => u.me) ?? [],
    topic: (name) => rooms.get(slug(name))?.topic ?? "",
    user(me) {
      return stub(Chat, {
        ...real,
        join: ({ name }) => {
          const { room, user } = enter(name, me, true);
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
