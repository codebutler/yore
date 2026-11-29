import { defined } from "../invariants.ts";
// An in-memory YoreNet for tests: Rooms.join, channels and peers with no
// network. Every Rooms stub made from one hub is a peer on the same fake
// network, so two test runs (two programs) sharing a hub talk to each other
// exactly as two desktops in one room would. Delivery is on a microtask, like
// a real message's arrival. Not imported by app code.

import type { JsonValue } from "../../std/json-value.ts";
import { promiseFrom } from "../../std/promise.ts";
import { implement, stub } from "../bindings/define.ts";
import { Rooms } from "../generated/net/rooms/Rooms.ts";
import { Room } from "../generated/net/rooms/Room.ts";
import { RoomChannel } from "../generated/net/rooms/RoomChannel.ts";
import { ByteChannel } from "../generated/net/rooms/ByteChannel.ts";
import { Announcement } from "../generated/net/rooms/Announcement.ts";
import { createDelivery } from "./test-delivery.ts";

type MessageFire = (args: { e: { from: string; data: JsonValue } }) => void;
type BytesFire = (args: { e: { from: string; bytes: Uint8Array; meta: JsonValue | null } }) => void;
type PeerFire = (args: { e: { peer: string } }) => void;

interface Member {
  readonly peer: string;
  readonly channels: Map<string, MessageFire[]>;
  readonly byteChannels: Map<string, BytesFire[]>;
  readonly joins: PeerFire[];
  readonly leaves: PeerFire[];
  joined: boolean;
}

/** Another desktop in a room, driven from TypeScript (a test's FakeNet.rooms). */
export interface TestRoomVisitor {
  readonly peerId: string;
  readonly joined: boolean;
  /** The other peers in the room. */
  peers(): string[];
  /** Send on a channel, to everyone or to one peer. */
  send(channel: string, data: JsonValue, to: string | null): void;
  leave(): void;
}

/** One fake network: rooms by app and name, each with its members. */
export interface TestRoomHub {
  /** Another desktop, `peer`, joins the room `name` (in `app`; every
   *  program's when null) with no program behind it; already in it, the
   *  same visitor. */
  visit(peer: string, name: string, app: string | null): TestRoomVisitor;
  /** Resolves once every message, join and leave set off so far has been
   *  delivered. */
  drain(): Promise<boolean>;
  /** How many deliveries were ever queued. */
  deliveries(): number;
  /** The Rooms binding for one peer (one program) on this network. */
  peer(name: string): ReturnType<typeof stub<typeof Rooms>>;
  /** Everything sent, in order: [room, channel, from, to (null: everyone),
   *  data] (a byte channel's data is its bytes' count). */
  readonly sent: [string, string, string, string | null, JsonValue][];
  /** Empties every room and the record of what was sent (between tests):
   *  the members that joined before, and their handlers, are gone. */
  reset(): void;
}

export function createTestRoomHub(): TestRoomHub {
  const rooms = new Map<string, Member[]>();
  const sent: TestRoomHub["sent"] = [];
  const delivery = createDelivery();
  const later = delivery.later;
  /** The visitors in each room, by room key and peer id. */
  const visitors = new Map<string, TestRoomVisitor>();
  const keyOf = (name: string, app: string | null | undefined) => `${app ?? "yore-rooms"}/${name}`;

  /** `peer` comes into the room: the members already there hear it. */
  function enter(peer: string, key: string): { me: Member; members: Member[] } {
    const members =
      rooms.get(key) ??
      defined(rooms.set(key, []).get(key), "rooms.set(key, []).get(key) must exist");
    const me: Member = {
      peer,
      channels: new Map(),
      byteChannels: new Map(),
      joins: [],
      leaves: [],
      joined: true,
    };
    for (const other of members) {
      if (!other.joined) continue;
      for (const fire of other.joins)
        later(() => {
          fire({ e: { peer } });
        });
    }
    members.push(me);
    return { me, members };
  }
  function sendAs(
    me: Member,
    members: Member[],
    name: string,
    channelName: string,
    data: JsonValue,
    to: string | null,
  ) {
    if (!me.joined) return;
    sent.push([name, channelName, me.peer, to, data]);
    const targets = to === me.peer ? [me] : members.filter((m) => m !== me);
    for (const m of targets) {
      if (!m.joined || (to && to !== me.peer && m.peer !== to)) continue;
      for (const fire of m.channels.get(channelName) ?? [])
        later(() => {
          fire({ e: { from: me.peer, data } });
        });
    }
  }
  function leaveAs(me: Member, members: Member[]) {
    if (!me.joined) return;
    me.joined = false;
    for (const other of members)
      if (other.joined)
        for (const fire of other.leaves)
          later(() => {
            fire({ e: { peer: me.peer } });
          });
  }
  const peersOf = (me: Member, members: Member[]) =>
    me.joined ? members.filter((m) => m !== me && m.joined).map((m) => m.peer) : [];

  function joinAs(peer: string, key: string, name: string) {
    const { me, members } = enter(peer, key);
    const channels = new Map<string, ReturnType<typeof implement<typeof RoomChannel>>>();
    const channel = (channelName: string) => {
      const known = channels.get(channelName);
      if (known) return known;
      const handlers: MessageFire[] = me.channels.get(channelName) ?? [];
      me.channels.set(channelName, handlers);
      const send = (data: JsonValue, to: string | null) => {
        sendAs(me, members, name, channelName, data, to);
      };
      // An announcement sends now and to each peer that comes in (no
      // heartbeat: the fake network drops nothing).
      const announcement = (first: JsonValue | null) => {
        let value = first;
        let stopped = false;
        const say = (to: string | null) => {
          if (!stopped && value !== null) send(value, to);
        };
        me.joins.push(({ e }) => {
          say(e.peer);
        });
        say(null);
        return implement(Announcement, {
          props: { value: { get: () => value } },
          methods: {
            update: ({ value: next }) => {
              value = (next ?? null) as JsonValue | null;
              say(null);
            },
            announce: ({ to }) => {
              say(to ?? null);
            },
            stop: () => {
              stopped = true;
            },
          },
        });
      };
      const made = implement(RoomChannel, {
        props: { name: { get: () => channelName } },
        methods: {
          announce: ({ value }) => announcement((value ?? null) as JsonValue | null),
          send: ({ data, to }) => {
            send(data as JsonValue, to ?? null);
          },
        },
        events: { Message: (fire) => void handlers.push(fire) },
      });
      channels.set(channelName, made);
      return made;
    };
    const byteChannels = new Map<string, ReturnType<typeof implement<typeof ByteChannel>>>();
    const byteChannel = (channelName: string) => {
      const known = byteChannels.get(channelName);
      if (known) return known;
      const handlers: BytesFire[] = me.byteChannels.get(channelName) ?? [];
      me.byteChannels.set(channelName, handlers);
      const made = implement(ByteChannel, {
        props: { name: { get: () => channelName } },
        methods: {
          send: ({ bytes, to, meta }) => {
            if (!me.joined) return;
            sent.push([name, channelName, peer, to ?? null, bytes.length]);
            const targets = to === peer ? [me] : members.filter((m) => m !== me);
            for (const m of targets) {
              if (!m.joined || (to && to !== peer && m.peer !== to)) continue;
              for (const fire of m.byteChannels.get(channelName) ?? [])
                later(() => {
                  fire({
                    e: { from: peer, bytes: bytes.slice(), meta: (meta ?? null) as JsonValue },
                  });
                });
            }
          },
          sendAwait: ({ bytes, to, meta }) =>
            promiseFrom(() => {
              if (!me.joined) return;
              sent.push([name, channelName, peer, to ?? null, bytes.length]);
              const targets = to === peer ? [me] : members.filter((m) => m !== me);
              for (const m of targets) {
                if (!m.joined || (to && to !== peer && m.peer !== to)) continue;
                for (const fire of m.byteChannels.get(channelName) ?? [])
                  later(() => {
                    fire({
                      e: { from: peer, bytes: bytes.slice(), meta: (meta ?? null) as JsonValue },
                    });
                  });
              }
            }),
        },
        events: { Message: (fire) => void handlers.push(fire) },
      });
      byteChannels.set(channelName, made);
      return made;
    };
    return implement(Room, {
      props: {
        name: { get: () => name },
        peerId: { get: () => peer },
        joined: { get: () => me.joined },
      },
      methods: {
        peers: () => peersOf(me, members),
        channel: ({ name: channelName }) => channel(channelName),
        byteChannel: ({ name: channelName }) => byteChannel(channelName),
        leave: () => {
          leaveAs(me, members);
        },
      },
      events: {
        Join: (fire) => {
          me.joins.push(fire);
          for (const other of members)
            if (other !== me && other.joined)
              later(() => {
                fire({ e: { peer: other.peer } });
              });
        },
        Leave: (fire) => void me.leaves.push(fire),
      },
    });
  }

  return {
    sent,
    drain: delivery.drain,
    deliveries: delivery.count,
    visit(peer, name, app) {
      const key = keyOf(name, app);
      const known = visitors.get(`${key}\n${peer}`);
      if (known?.joined) return known;
      const { me, members } = enter(peer, key);
      const visitor: TestRoomVisitor = {
        peerId: peer,
        get joined() {
          return me.joined;
        },
        peers: () => peersOf(me, members),
        send: (channel, data, to) => {
          sendAs(me, members, name, channel, data, to);
        },
        leave: () => {
          leaveAs(me, members);
        },
      };
      visitors.set(`${key}\n${peer}`, visitor);
      return visitor;
    },
    reset() {
      rooms.clear();
      visitors.clear();
      sent.length = 0;
    },
    peer(peerName) {
      return stub(Rooms, {
        join: ({ name, options }) => joinAs(peerName, keyOf(name, options?.app), name),
      });
    },
  };
}
