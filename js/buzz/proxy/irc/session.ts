// session.ts — IRC server facade over the Buzz chat bridge.

import { connSurface } from "../../../vnet/services.ts";
import type { TcpConn } from "../../../vnet/services.ts";
import { current as currentIdentity } from "../../../identity.ts";
import { getRoster, setStatus } from "../../presence.ts";
import {
  acquireBridge,
  sendImToPubkey,
  joinBridgeRoom,
  leaveBridgeRoom,
  sendBridgeChat,
  listBridgeRooms,
} from "../chat-bridge.ts";
import {
  buildNickMap,
  resolveNick,
  sanitizeNick,
  channelForSlug,
  slugFromChannel,
  type NickEntry,
} from "../nicks.ts";
import { parseIrcLine, encodeIrcLine, createLineBuffer } from "./framing.ts";
import {
  ircChannelJoin,
  ircChannelPart,
  ircChannelNicks,
  ircChannelPrivmsg,
  ircChannelAnnounceJoin,
  type IrcChannelMember,
} from "./channels.ts";

const SERVER = "buzz.internal";

function dbg(...args: unknown[]): void {
  try {
    if (globalThis.localStorage?.getItem("cb.buzz.ircDebug") === "1") {
      console.log("[buzz-irc]", ...args);
    }
  } catch {
    /* */
  }
}

export async function handleIrcConnection(socket: TcpConn): Promise<void> {
  const surface = connSurface(socket);
  let nick = "";
  let user = "";
  let registered = false;
  let nickMap = new Map<string, NickEntry>();
  const joined = new Set<string>();
  /** Channels touched before NICK/USER (Comic Chat PRIVMSGs #room first). */
  const pendingJoin = new Set<string>();
  let release: (() => void) | null = null;

  const write = (cmd: string, params: string[] = [], prefix = SERVER) => {
    dbg("→", cmd, params.join(" "));
    surface.write(encodeIrcLine(cmd, params, prefix));
  };
  const numeric = (code: string, params: string[]) => {
    write(code, [nick || "*", ...params]);
  };

  const refreshNicks = () => {
    const me = currentIdentity()?.signingPubkey;
    nickMap = buildNickMap(getRoster(), me);
  };

  const handlers = {
    onIm(fromPubkey: string, screenName: string, text: string, action?: boolean) {
      refreshNicks();
      let entry = [...nickMap.values()].find((e) => e.pubkey === fromPubkey);
      const from = entry?.nick || sanitizeNick(screenName);
      if (action) {
        write("PRIVMSG", [nick, `\x01ACTION ${text}\x01`], `${from}!${from}@${SERVER}`);
      } else {
        write("PRIVMSG", [nick, text], `${from}!${from}@${SERVER}`);
      }
    },
    onChat(slug: string, fromPubkey: string, screenName: string, text: string, action?: boolean) {
      const chan = channelForSlug(slug);
      if (!joined.has(slug)) return;
      refreshNicks();
      const me = currentIdentity()?.signingPubkey;
      if (fromPubkey === me) return;
      const entry = [...nickMap.values()].find((e) => e.pubkey === fromPubkey);
      const from = entry?.nick || sanitizeNick(screenName);
      if (action) {
        write("PRIVMSG", [chan, `\x01ACTION ${text}\x01`], `${from}!${from}@${SERVER}`);
      } else {
        write("PRIVMSG", [chan, text], `${from}!${from}@${SERVER}`);
      }
    },
    onRoster() {
      refreshNicks();
    },
  };

  const member: IrcChannelMember = {
    get nick() {
      return nick || "guest";
    },
    write,
  };

  const joinChannel = async (slug: string): Promise<boolean> => {
    if (!slug || joined.has(slug)) return joined.has(slug);
    const ok = await joinBridgeRoom(slug, handlers);
    if (!ok) {
      numeric("403", [channelForSlug(slug), "Cannot join channel"]);
      return false;
    }
    joined.add(slug);
    ircChannelJoin(slug, member);
    const chan = channelForSlug(slug);
    write("JOIN", [chan], `${nick}!${user || nick}@${SERVER}`);
    numeric("332", [chan, "Buzz room #" + slug]);
    refreshNicks();
    const ircNicks = ircChannelNicks(slug);
    const rosterNicks = [...nickMap.values()].map((n) => n.nick);
    const names = [...new Set([nick, ...ircNicks, ...rosterNicks])];
    numeric("353", ["=", chan, names.join(" ")]);
    numeric("366", [chan, "End of /NAMES list."]);
    // Don't ircChannelAnnounceJoin — Comic Chat's debug build aborts on peer
    // JOIN while the Chat Room List is up. NAMES already lists co-members.
    void ircChannelAnnounceJoin;
    return true;
  };

  const finishRegister = async () => {
    if (registered || !nick) return;
    registered = true;
    try {
      release = await acquireBridge(handlers);
    } catch (e) {
      numeric("464", ["Password incorrect / Buzz offline"]);
      dbg("register failed", e);
      surface.close();
      return;
    }
    refreshNicks();
    const me = currentIdentity();
    numeric("001", [`Welcome to Buzz IRC bridge ${nick}`]);
    numeric("002", [`Your host is ${SERVER}, running pc-buzz-irc`]);
    numeric("003", ["This server was created for guest AIM/IRC clients"]);
    numeric("004", [SERVER, "pc-buzz-irc", "iw", "nt"]);
    numeric("251", ["There are " + (nickMap.size + 1) + " users on 1 server"]);
    numeric("376", ["End of /MOTD command."]);
    write("NOTICE", [
      nick,
      `Signed on as host ${me?.screenName || "?"} — PRIVMSG nicks = Buzz IMs, JOIN #slug = rooms`,
    ]);
    dbg("registered", nick);
    // Comic Chat (and some classic clients) PRIVMSG #channel before NICK/USER.
    // Join those rooms now so the client gets JOIN/332/353 and opens the room.
    for (const slug of pendingJoin) {
      await joinChannel(slug);
    }
    pendingJoin.clear();
  };

  const lineBuf = createLineBuffer((line) => {
    void onLine(line);
  });

  async function onLine(line: string): Promise<void> {
    const msg = parseIrcLine(line);
    dbg("←", msg.command, msg.params.join(" "));
    switch (msg.command) {
      case "NICK": {
        nick = sanitizeNick(msg.params[0] || "guest");
        await finishRegister();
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
        const target = msg.params[0] || "";
        let text = msg.params[1] || "";
        let action = false;
        if (text.startsWith("\x01ACTION ") && text.endsWith("\x01")) {
          action = true;
          text = text.slice("\x01ACTION ".length, -1);
        }
        if (target.startsWith("#")) {
          const slug = slugFromChannel(target);
          if (!registered) {
            pendingJoin.add(slug);
            break;
          }
          if (!joined.has(slug)) await joinChannel(slug);
          // Fan-out to other IRC clients on this host (shared identity would
          // otherwise hide the message via the bridge self-echo filter).
          ircChannelPrivmsg(slug, member, text, action);
          await sendBridgeChat(slug, text, { action });
        } else {
          if (!registered) break;
          refreshNicks();
          const entry = resolveNick(nickMap, target);
          if (!entry) {
            numeric("401", [target, "No such nick"]);
            break;
          }
          const ok = await sendImToPubkey(entry.pubkey, text, { action });
          if (!ok) numeric("401", [target, "Peer offline"]);
        }
        break;
      }
      case "JOIN": {
        if (!registered) break;
        for (const part of (msg.params[0] || "").split(",")) {
          if (!part) continue;
          await joinChannel(slugFromChannel(part));
        }
        break;
      }
      case "PART": {
        const slug = slugFromChannel(msg.params[0] || "");
        ircChannelPart(slug, member);
        await leaveBridgeRoom(slug, handlers);
        joined.delete(slug);
        write("PART", [channelForSlug(slug)], `${nick}!${user || nick}@${SERVER}`);
        break;
      }
      case "LIST": {
        const rooms = listBridgeRooms();
        for (const slug of rooms) {
          numeric("322", [channelForSlug(slug), "0", "Buzz room"]);
        }
        // Advertise curated lobby even if not joined.
        if (!rooms.includes("lobby")) numeric("322", ["#lobby", "0", "Buzz lobby"]);
        numeric("323", ["End of /LIST"]);
        break;
      }
      case "NAMES": {
        const chan = msg.params[0] || "";
        refreshNicks();
        const slug = slugFromChannel(chan);
        const names = [
          ...new Set([
            nick,
            ...ircChannelNicks(slug),
            ...[...nickMap.values()].map((e) => e.nick),
          ]),
        ];
        numeric("353", ["=", chan, names.join(" ")]);
        numeric("366", [chan || "*", "End of /NAMES list."]);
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
        const msgText = msg.params[0] || "";
        if (msgText) await setStatus("away", msgText);
        else await setStatus("available", "");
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

  surface.onData((chunk) => lineBuf.push(chunk));
  surface.onClose(() => {
    dbg("closed", nick);
    for (const slug of joined) {
      ircChannelPart(slug, member);
      void leaveBridgeRoom(slug, handlers);
    }
    joined.clear();
    release?.();
    release = null;
  });

  // Prompt registration if client is quiet — some clients wait for notice.
  write("NOTICE", ["*", "Buzz IRC bridge — send NICK/USER to register"]);
}
