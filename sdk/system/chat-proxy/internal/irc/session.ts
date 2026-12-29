// session.ts — IRC server facade over the Buzz chat bridge.
// Each TCP connection mints its own ephemeral Buzz identity.

import { connSurface } from "../../../vnet/internal/services.ts";
import type { TcpConn } from "../../../vnet/internal/services.ts";
import { current as hostIdentity } from "../../../identity/internal/keys.ts";
import { getRoster } from "../../../presence.ts";
import {
  acquireBridge,
  sendImToPubkey,
  joinBridgeRoom,
  leaveBridgeRoom,
  sendBridgeChat,
  listBridgeRooms,
  setGuestStatus,
  renameBridgeGuest,
} from "../chat-bridge.ts";
import { mintGuestIdentity, type GuestIdentity } from "../guest-identity.ts";
import {
  buildNickMap,
  resolveNick,
  sanitizeNick,
  channelForSlug,
  slugFromChannel,
  type NickEntry,
} from "../nicks.ts";
import { parseIrcLine, encodeIrcLine, createLineBuffer } from "./framing.ts";
import { readLocalStorage } from "../../../../platform/storage.ts";
import { promiseFrom } from "../../../../std/promise.ts";

const SERVER = "buzz.internal";

function dbg(...args: unknown[]): void {
  if (readLocalStorage("yore.buzz.ircDebug") === "1") console.log("[buzz-irc]", ...args);
}

export function handleIrcConnection(socket: TcpConn): Promise<void> {
  return promiseFrom(() => {
    const surface = connSurface(socket);
    let nick = "";
    let user = "";
    let registered = false;
    let identity: GuestIdentity | null = null;
    let nickMap = new Map<string, NickEntry>();
    const joined = new Set<string>();
    const roomMembers = new Map<string, Map<string, NickEntry>>();
    let release: (() => void) | null = null;
    let closed = false;

    const write = (cmd: string, params: string[] = [], prefix = SERVER, forceTrailing = false) => {
      surface.write(encodeIrcLine(cmd, params, prefix, forceTrailing));
    };
    const numeric = (code: string, params: string[], forceTrailing = false) => {
      write(code, [nick || "*", ...params], SERVER, forceTrailing);
    };

    const refreshNicks = () => {
      const me = identity?.signingPubkey;
      nickMap = buildNickMap(getRoster(), me);
      // Host Buzz user is not on their own roster — inject so guests can IM them.
      const host = hostIdentity();
      if (host?.signingPubkey && host.signingPubkey !== me) {
        const hostNick = sanitizeNick(host.screenName || "host");
        const key = hostNick.toLowerCase();
        if (![...nickMap.values()].some((e) => e.pubkey === host.signingPubkey)) {
          nickMap.set(key, {
            nick: hostNick,
            pubkey: host.signingPubkey,
            screenName: host.screenName || hostNick,
          });
        }
      }
    };

    const membersInRoom = (slug: string): Map<string, NickEntry> => {
      const members = new Map<string, NickEntry>();
      const host = hostIdentity();
      const present = new Set(
        getRoster()
          .filter((peer) => peer.rooms.includes(slug))
          .map((peer) => peer.pubkey),
      );
      if (host?.signingPubkey && listBridgeRooms().includes(slug)) {
        present.add(host.signingPubkey);
      }
      for (const entry of nickMap.values()) {
        if (present.has(entry.pubkey)) members.set(entry.pubkey, entry);
      }
      return members;
    };

    const namesForRoom = (slug: string): string[] => [
      ...(joined.has(slug) ? [nick] : []),
      ...[...membersInRoom(slug).values()].map((entry) => entry.nick),
    ];

    const refreshRoomMembers = () => {
      if (closed || !registered) return;
      for (const slug of joined) {
        const before = roomMembers.get(slug) || new Map<string, NickEntry>();
        const after = membersInRoom(slug);
        const chan = channelForSlug(slug);
        for (const [pubkey, prior] of before) {
          const current = after.get(pubkey);
          if (!current) write("PART", [chan], `${prior.nick}!${prior.nick}@${SERVER}`);
          else if (current.nick !== prior.nick) {
            write("NICK", [current.nick], `${prior.nick}!${prior.nick}@${SERVER}`, true);
          }
        }
        for (const [pubkey, current] of after) {
          if (!before.has(pubkey)) {
            write("JOIN", [chan], `${current.nick}!${current.nick}@${SERVER}`);
          }
        }
        roomMembers.set(slug, after);
      }
    };

    const handlers = {
      get identity(): GuestIdentity {
        if (!identity) throw new Error("irc: identity not ready");
        return identity;
      },
      onIm(fromPubkey: string, screenName: string, text: string, action?: boolean) {
        if (!registered || !nick) return;
        refreshNicks();
        const entry = [...nickMap.values()].find((e) => e.pubkey === fromPubkey);
        const from = entry?.nick || sanitizeNick(screenName);
        const body = action ? `\x01ACTION ${text}\x01` : text;
        // Always use trailing-param form so clients keep even a one-word body.
        write("PRIVMSG", [nick, body], `${from}!${from}@${SERVER}`, true);
        dbg("→ PRIVMSG from", from, "to", nick, body.slice(0, 80));
      },
      onChat(slug: string, fromPubkey: string, screenName: string, text: string, action?: boolean) {
        const chan = channelForSlug(slug);
        if (!joined.has(slug)) return;
        refreshNicks();
        if (identity && fromPubkey === identity.signingPubkey) return;
        const entry = [...nickMap.values()].find((e) => e.pubkey === fromPubkey);
        const from = entry?.nick || sanitizeNick(screenName);
        if (action) {
          write("PRIVMSG", [chan, `\x01ACTION ${text}\x01`], `${from}!${from}@${SERVER}`, true);
        } else {
          write("PRIVMSG", [chan, text], `${from}!${from}@${SERVER}`, true);
        }
      },
      onRoster() {
        refreshNicks();
        refreshRoomMembers();
      },
    };

    const finishRegister = async () => {
      if (registered || !nick) return;
      registered = true;
      identity = mintGuestIdentity(nick);
      let releaseBridge: () => void;
      try {
        releaseBridge = await acquireBridge(handlers);
      } catch (e) {
        numeric("464", ["Password incorrect / Buzz offline"]);
        dbg("register failed", e);
        surface.close();
        return;
      }
      // The client may hang up while the bridge is still coming up. onClose
      // had no release to call then, so give the session back here; otherwise
      // it stays in the bridge's sessions with nothing behind it.
      if (closed) {
        releaseBridge();
        identity = null;
        return;
      }
      release = releaseBridge;
      refreshNicks();
      numeric("001", [`Welcome to Buzz IRC bridge ${nick}`]);
      numeric("002", [`Your host is ${SERVER}, running pc-buzz-irc`]);
      numeric("003", ["This server was created for guest AIM/IRC clients"]);
      numeric("004", [SERVER, "pc-buzz-irc", "iw", "nt"]);
      numeric("251", ["There are " + String(nickMap.size + 1) + " users on 1 server"]);
      numeric("376", ["End of /MOTD command."]);
      write("NOTICE", [
        nick,
        `Signed on as ${identity.screenName} (${identity.signingPubkey.slice(0, 8)}…) — PRIVMSG nicks = Buzz IMs, JOIN #slug = rooms`,
      ]);
      dbg("registered", nick, "pubkey", identity.signingPubkey.slice(0, 12));
    };

    const lineBuf = createLineBuffer((line) => {
      void onLine(line);
    });

    async function onLine(line: string): Promise<void> {
      const msg = parseIrcLine(line);
      dbg("←", msg.command, msg.params.join(" "));
      switch (msg.command) {
        case "NICK": {
          const nextNick = sanitizeNick(msg.params[0] || "guest");
          if (!registered) {
            nick = nextNick;
            await finishRegister();
            break;
          }
          if (nextNick === nick || !identity) break;
          const priorNick = nick;
          nick = nextNick;
          // A signed presence update keeps the same guest key in every room, so
          // peers see NICK rather than a PART/JOIN pair. Acknowledge the change
          // to the requesting client too; XChat waits for that before relabeling.
          write("NICK", [nextNick], `${priorNick}!${user || priorNick}@${SERVER}`, true);
          await renameBridgeGuest(identity, nextNick);
          break;
        }
        case "USER": {
          user = msg.params[0] || "guest";
          await finishRegister();
          break;
        }
        case "PING": {
          write("PONG", [msg.params[0] || SERVER]);
          break;
        }
        case "QUIT": {
          surface.close();
          break;
        }
        case "PRIVMSG": {
          if (!registered || !identity) break;
          const target = msg.params[0] || "";
          let text = msg.params[1] || "";
          let action = false;
          if (text.startsWith("\x01ACTION ") && text.endsWith("\x01")) {
            action = true;
            text = text.slice("\x01ACTION ".length, -1);
          }
          if (target.startsWith("#")) {
            const slug = slugFromChannel(target);
            await sendBridgeChat(identity, slug, text, { action });
          } else {
            refreshNicks();
            const entry = resolveNick(nickMap, target);
            if (!entry) {
              numeric("401", [target, "No such nick"]);
              break;
            }
            const problem = await sendImToPubkey(identity, entry.pubkey, text, { action });
            if (problem) numeric("401", [target, problem]);
          }
          break;
        }
        case "JOIN": {
          if (!registered || !identity) break;
          for (const part of (msg.params[0] || "").split(",")) {
            if (!part) continue;
            const slug = slugFromChannel(part);
            const ok = await joinBridgeRoom(slug, handlers);
            if (!ok) {
              numeric("403", [channelForSlug(slug), "Cannot join channel"]);
              continue;
            }
            joined.add(slug);
            const chan = channelForSlug(slug);
            write("JOIN", [chan], `${nick}!${user || nick}@${SERVER}`);
            numeric("332", [chan, "Buzz room #" + slug]);
            refreshNicks();
            roomMembers.set(slug, membersInRoom(slug));
            numeric("353", ["=", chan, namesForRoom(slug).join(" ")], true);
            numeric("366", [chan, "End of /NAMES list."]);
          }
          break;
        }
        case "PART": {
          const slug = slugFromChannel(msg.params[0] || "");
          await leaveBridgeRoom(slug, handlers);
          joined.delete(slug);
          roomMembers.delete(slug);
          write("PART", [channelForSlug(slug)], `${nick}!${user || nick}@${SERVER}`);
          break;
        }
        case "LIST": {
          const rooms = listBridgeRooms();
          for (const slug of rooms) {
            numeric("322", [channelForSlug(slug), "0", "Buzz room"]);
          }
          if (!rooms.includes("lobby")) numeric("322", ["#lobby", "0", "Buzz lobby"]);
          numeric("323", ["End of /LIST"]);
          break;
        }
        case "NAMES": {
          refreshNicks();
          const channels = msg.params[0] ? [msg.params[0]] : [...joined].map(channelForSlug);
          for (const chan of channels) {
            numeric("353", ["=", chan, namesForRoom(slugFromChannel(chan)).join(" ")], true);
            numeric("366", [chan, "End of /NAMES list."]);
          }
          if (!channels.length) numeric("366", ["*", "End of /NAMES list."]);
          break;
        }
        case "WHOIS": {
          refreshNicks();
          const target = msg.params[0] || "";
          const entry = resolveNick(nickMap, target);
          if (!entry) {
            numeric("401", [target, "No such nick"]);
            break;
          }
          numeric("311", [entry.nick, entry.nick, SERVER, "*", entry.screenName]);
          numeric("312", [entry.nick, SERVER, "Buzz P2P"]);
          numeric("320", [entry.nick, "pubkey: " + entry.pubkey]);
          numeric("318", [entry.nick, "End of /WHOIS list."]);
          break;
        }
        case "AWAY": {
          if (!identity) break;
          const msgText = msg.params[0] || "";
          if (msgText) await setGuestStatus(identity, "away", msgText);
          else await setGuestStatus(identity, "available", "");
          break;
        }
        case "MOTD":
        case "VERSION":
        case "LUSERS":
          break;
        default:
          if (registered && msg.command) {
            numeric("421", [msg.command, "Unknown command"]);
          }
      }
    }

    surface.onData((chunk) => {
      lineBuf.push(chunk);
    });
    surface.onClose(() => {
      closed = true;
      dbg("closed", nick);
      const slugs = [...joined];
      joined.clear();
      // Silent room leaves first (no lobby re-announce), then goodbyeGuest via
      // release() so the roster drops to offline and stays there.
      void (async () => {
        for (const slug of slugs) {
          try {
            await leaveBridgeRoom(slug, handlers, { silent: true });
          } catch (e) {
            dbg("leave on close failed", slug, e);
          }
        }
        // No release yet means registration is still in flight; finishRegister
        // releases the bridge when it lands and needs the identity to do it.
        if (!release) return;
        release();
        release = null;
        identity = null;
      })();
    });

    write("NOTICE", ["*", "Buzz IRC bridge — send NICK/USER to register"]);
  });
}
