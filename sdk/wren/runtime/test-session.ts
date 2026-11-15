// An in-memory YoreLink for tests: YoreLink.host / join over real Sessions
// whose Y.Docs are linked to each other in memory instead of over Trystero.
// Only the transport is fake — shared maps, lists, texts, their events and
// the can-a-peer-edit rule are the real ones (sdk/net/yorelink.ts). Every
// program made from one hub is a user on the same fake network, so two
// test runs sharing a hub are in each other's sessions. A peer is connected
// (the host verified) a microtask after it joins; updates cross on a
// microtask. Not imported by app code.

import { Y } from "../../../vendor/yjs/yjs.mjs";
import type { Session } from "../../net/yorelink.ts";
import { stub } from "../bindings/define.ts";
import { YoreLink } from "../generated/net/yorelink/YoreLink.ts";
import { wrapSession } from "../generated/net/yorelink/host.ts";
import { parseJoinParams } from "../../net/yorelink/invite.ts";
import {
  sessionMaker,
  type LinkStatus,
  type SessionLink,
} from "../../net/yorelink/internal/session-link.ts";
import { createDelivery } from "./test-delivery.ts";
import { promiseFrom } from "../../std/promise.ts";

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
  readonly invite: string;
  readonly members: Member[];
}

/** One fake YoreLink network. */
export interface TestSessionHub {
  /** The YoreLink binding for one user on this network. */
  user(me: TestSessionUser): ReturnType<typeof stub<typeof YoreLink>>;
  /** YoreLink.host / join as TypeScript sees them, for one user. */
  sessions(me: TestSessionUser): {
    host(options?: { name?: string; scheme?: string }): Session;
    join(invite: string): Session;
  };
  /** The invites of the sessions `pubkey` hosted, oldest first. */
  hostedBy(pubkey: string): string[];
  /** Resolves once every update, admission and status change set off so
   *  far has crossed. */
  drain(): Promise<boolean>;
  /** How many deliveries were ever queued. */
  deliveries(): number;
  /** Forgets every session and its members (between tests). */
  reset(): void;
}

export function createTestSessionHub(): TestSessionHub {
  const rooms = new Map<string, Room>();
  let seq = 0;
  const delivery = createDelivery();
  const later = delivery.later;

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
      for (const fn of m.fns)
        later(() => {
          fn(status);
        });
    }
  }

  function enter(room: Room, secret: string, member: Member, scheme: string): SessionLink {
    for (const other of room.members)
      Y.applyUpdate(member.doc, Y.encodeStateAsUpdate(other.doc), "remote");
    room.members.push(member);
    member.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === "remote") return;
      for (const other of room.members)
        if (other !== member)
          later(() => {
            Y.applyUpdate(other.doc, update, "remote");
          });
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
      invite: `${scheme}:join?s=${secret}&k=${room.host.pubkey}`,
      status: () => statusFor(room, member),
      onStatus: (fn) => void member.fns.push(fn),
      leave: () => {
        return promiseFrom(() => {
          if (left) return;
          left = true;
          room.members.splice(room.members.indexOf(member), 1);
          if (member.role === "host")
            for (const m of room.members) if (m.state === "connected") m.state = "disconnected";
          announce(room);
        });
      },
    };
  }

  function host(me: TestSessionUser, name: string, scheme: string, signal?: AbortSignal): Session {
    seq += 1;
    const secret = `secret${String(seq)}`;
    const room: Room = {
      name,
      host: me,
      invite: `${scheme}:join?s=${secret}&k=${me.pubkey}`,
      members: [],
    };
    rooms.set(secret, room);
    const member: Member = {
      user: me,
      role: "host",
      doc: new Y.Doc(),
      state: "connected",
      fns: [],
    };
    const link = enter(room, secret, member, scheme);
    if (!sessionMaker.make) throw new Error("The test session maker has no make capability");
    return sessionMaker.make(member.doc, link, room.name, signal);
  }

  function join(me: TestSessionUser, invite: string, signal?: AbortSignal): Session {
    let params: { secret: string } | null = null;
    let scheme = "yorelink";
    try {
      const url = new URL(invite);
      scheme = url.protocol.slice(0, -1);
      params = parseJoinParams(url);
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
    const link = enter(room, params.secret, member, scheme);
    if (!sessionMaker.make) throw new Error("The test session maker has no make capability");
    return sessionMaker.make(member.doc, link, "", signal);
  }

  return {
    drain: delivery.drain,
    deliveries: delivery.count,
    hostedBy: (pubkey) =>
      [...rooms.values()].filter((r) => r.host.pubkey === pubkey).map((r) => r.invite),
    reset() {
      rooms.clear();
      seq = 0;
    },
    user(me) {
      return stub(YoreLink, {
        host: ({ options }, { signal }) =>
          wrapSession.wrap(host(me, options?.name ?? "", options?.scheme ?? "yorelink", signal)),
        join: ({ invite }, { signal }) => wrapSession.wrap(join(me, invite, signal)),
      });
    },
    sessions(me) {
      return {
        host: (options = {}) => host(me, options.name ?? "", options.scheme ?? "yorelink"),
        join: (invite) => join(me, invite),
      };
    },
  };
}
