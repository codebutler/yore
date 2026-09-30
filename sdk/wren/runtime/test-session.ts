// An in-memory YoreLink for tests: YoreLink.host / join over real Sessions
// whose Y.Docs are linked to each other in memory instead of over Trystero.
// Only the transport is fake — shared maps, lists, texts, their events and
// the can-a-peer-edit rule are the real ones (sdk/net/yorelink.ts). Every
// program made from one hub is a user on the same fake network, so two
// test runs sharing a hub are in each other's sessions. A peer is connected
// (the host verified) a microtask after it joins; updates cross on a
// microtask. Not imported by app code.

import { Y } from "../../../vendor/yjs/yjs.mjs";
import { stub } from "../bindings/define.ts";
import { YoreLink } from "../generated/net/yorelink/YoreLink.ts";
import { wrapSession } from "../generated/net/yorelink/host.ts";
import { parseJoinParams } from "../../net/yorelink/invite.ts";
import {
  sessionMaker,
  type LinkStatus,
  type SessionLink,
} from "../../net/yorelink/internal/session-link.ts";

/** Who a test user is. */
export interface TestSessionUser {
  readonly pubkey: string;
  readonly screenName: string;
}

interface Member {
  readonly user: TestSessionUser;
  readonly role: "host" | "peer";
  readonly doc: Y.Doc;
  state: string;
  readonly fns: ((status: LinkStatus) => void)[];
}

interface Room {
  readonly name: string;
  readonly host: TestSessionUser;
  readonly members: Member[];
}

/** One fake YoreLink network. */
export interface TestSessionHub {
  /** The YoreLink binding for one user on this network. */
  user(me: TestSessionUser): ReturnType<typeof stub<typeof YoreLink>>;
}

export function createTestSessionHub(): TestSessionHub {
  const rooms = new Map<string, Room>();
  let seq = 0;
  const later = (fn: () => void) => queueMicrotask(fn);

  function statusFor(room: Room, member: Member): LinkStatus {
    const others = room.members.filter((m) => m !== member);
    const hostHere = room.members.some((m) => m.role === "host");
    return {
      state: member.state,
      hostName: member.role === "host" || hostHere ? room.host.screenName : "",
      hostDocName: room.name,
      participants: [member, ...others].map((m) => ({
        name: m.user.screenName,
        role: m.role,
        isSelf: m === member,
        pubkey: m.user.pubkey,
      })),
    };
  }

  function announce(room: Room) {
    for (const m of room.members) {
      const status = statusFor(room, m);
      for (const fn of m.fns) later(() => fn(status));
    }
  }

  function enter(room: Room, secret: string, member: Member): SessionLink {
    for (const other of room.members)
      Y.applyUpdate(member.doc, Y.encodeStateAsUpdate(other.doc), "remote");
    room.members.push(member);
    member.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === "remote") return;
      for (const other of room.members)
        if (other !== member) later(() => Y.applyUpdate(other.doc, update, "remote"));
    });
    if (member.role === "peer")
      later(() => {
        if (room.members.includes(member) && member.state === "connecting")
          member.state = "connected";
        announce(room);
      });
    else announce(room);
    let left = false;
    return {
      role: member.role,
      invite: `yorelink:join?s=${secret}&k=${room.host.pubkey}`,
      status: () => statusFor(room, member),
      onStatus: (fn) => void member.fns.push(fn),
      leave: async () => {
        if (left) return;
        left = true;
        room.members.splice(room.members.indexOf(member), 1);
        if (member.role === "host")
          for (const m of room.members) if (m.state === "connected") m.state = "disconnected";
        announce(room);
      },
    };
  }

  return {
    user(me) {
      return stub(YoreLink, {
        host: ({ options }, { signal }) => {
          seq += 1;
          const secret = `secret${seq}`;
          const room: Room = { name: options?.name ?? "", host: me, members: [] };
          rooms.set(secret, room);
          const member: Member = {
            user: me,
            role: "host",
            doc: new Y.Doc(),
            state: "connected",
            fns: [],
          };
          const link = enter(room, secret, member);
          return wrapSession.wrap(sessionMaker.make!(member.doc, link, room.name, signal));
        },
        join: ({ invite }, { signal }) => {
          let params: { secret: string } | null = null;
          try {
            params = parseJoinParams(new URL(invite));
          } catch {
            params = null;
          }
          const room = params && rooms.get(params.secret);
          if (!params || !room) throw new Error("YoreLink.join: that is not a YoreLink invite.");
          const member: Member = {
            user: me,
            role: "peer",
            doc: new Y.Doc(),
            state: room.members.some((m) => m.role === "host") ? "connecting" : "disconnected",
            fns: [],
          };
          const link = enter(room, params.secret, member);
          return wrapSession.wrap(sessionMaker.make!(member.doc, link, "", signal));
        },
      });
    },
  };
}
