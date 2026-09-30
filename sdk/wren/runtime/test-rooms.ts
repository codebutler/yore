// An in-memory YoreNet for tests: Rooms.join, channels and peers with no
// network. Every Rooms stub made from one hub is a peer on the same fake
// network, so two test runs (two programs) sharing a hub talk to each other
// exactly as two desktops in one room would. Delivery is on a microtask, like
// a real message's arrival. Not imported by app code.

import type { JsonValue } from "../../std/json-value.ts";
import { implement, stub } from "../bindings/define.ts";
import { Rooms } from "../generated/net/rooms/Rooms.ts";
import { Room } from "../generated/net/rooms/Room.ts";
import { RoomChannel } from "../generated/net/rooms/RoomChannel.ts";

type MessageFire = (args: { e: { from: string; data: JsonValue } }) => void;
type PeerFire = (args: { e: { peer: string } }) => void;

interface Member {
  readonly peer: string;
  readonly channels: Map<string, MessageFire[]>;
  readonly joins: PeerFire[];
  readonly leaves: PeerFire[];
  joined: boolean;
}

/** One fake network: rooms by app and name, each with its members. */
export interface TestRoomHub {
  /** The Rooms binding for one peer (one program) on this network. */
  peer(name: string): ReturnType<typeof stub<typeof Rooms>>;
  /** Everything sent, in order: [room, channel, from, to (null: everyone), data]. */
  readonly sent: [string, string, string, string | null, JsonValue][];
}

export function createTestRoomHub(): TestRoomHub {
  const rooms = new Map<string, Member[]>();
  const sent: TestRoomHub["sent"] = [];
  const later = (fn: () => void) => queueMicrotask(fn);

  function joinAs(peer: string, key: string, name: string) {
    const members = rooms.get(key) ?? rooms.set(key, []).get(key)!;
    const me: Member = { peer, channels: new Map(), joins: [], leaves: [], joined: true };
    for (const other of members) {
      if (!other.joined) continue;
      for (const fire of other.joins) later(() => fire({ e: { peer } }));
    }
    members.push(me);
    const channels = new Map<string, ReturnType<typeof implement<typeof RoomChannel>>>();
    const channel = (channelName: string) => {
      const known = channels.get(channelName);
      if (known) return known;
      const handlers: MessageFire[] = me.channels.get(channelName) ?? [];
      me.channels.set(channelName, handlers);
      const made = implement(RoomChannel, {
        props: { name: { get: () => channelName } },
        methods: {
          send: ({ data, to }) => {
            if (!me.joined) return;
            sent.push([name, channelName, peer, to ?? null, data as JsonValue]);
            const targets = to === peer ? [me] : members.filter((m) => m !== me);
            for (const m of targets) {
              if (!m.joined || (to && to !== peer && m.peer !== to)) continue;
              for (const fire of m.channels.get(channelName) ?? [])
                later(() => fire({ e: { from: peer, data: data as JsonValue } }));
            }
          },
        },
        events: { Message: (fire) => void handlers.push(fire) },
      });
      channels.set(channelName, made);
      return made;
    };
    return implement(Room, {
      props: {
        name: { get: () => name },
        peerId: { get: () => peer },
        joined: { get: () => me.joined },
      },
      methods: {
        peers: () =>
          me.joined ? members.filter((m) => m !== me && m.joined).map((m) => m.peer) : [],
        channel: ({ name: channelName }) => channel(channelName),
        leave: () => {
          if (!me.joined) return;
          me.joined = false;
          for (const other of members)
            if (other.joined) for (const fire of other.leaves) later(() => fire({ e: { peer } }));
        },
      },
      events: {
        Join: (fire) => {
          me.joins.push(fire);
          for (const other of members)
            if (other !== me && other.joined) later(() => fire({ e: { peer: other.peer } }));
        },
        Leave: (fire) => void me.leaves.push(fire),
      },
    });
  }

  return {
    sent,
    peer(peerName) {
      return stub(Rooms, {
        join: ({ name, options }) =>
          joinAs(peerName, `${options?.app ?? "yore-rooms"}/${name}`, name),
      });
    },
  };
}
