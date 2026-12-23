import { requiredValue as checkedInvariant } from "../../../../platform/required-value.ts";
// session.ts — OSCAR auth + BOS facade for classic AIM 4.x/5.x.
// Single-port multiplex on :5190 (cookie reconnect = BOS). Debug:
// localStorage["yore.buzz.oscarDebug"]="1"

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
  setGuestStatus,
} from "../chat-bridge.ts";
import type { GuestIdentity } from "../guest-identity.ts";
import { buildNickMap, sanitizeNick, type NickEntry } from "../nicks.ts";
import {
  encodeFlap,
  createFlapParser,
  FLAP_CH_NEW,
  FLAP_CH_SNAC,
  FLAP_CH_CLOSE,
  FLAP_CH_KEEPALIVE,
} from "./flap.ts";
import {
  encodeSnac,
  decodeSnac,
  FG_OSERVICE,
  FG_LOCATE,
  FG_BUDDY,
  FG_ICBM,
  FG_CHAT_NAV,
  FG_CHAT,
  FG_BUCP,
  FG_PRIVACY,
} from "./snac.ts";
import {
  encodeTlv,
  encodeTlvs,
  decodeTlvs,
  findTlv,
  tlvString,
  u16be,
  u32be,
  concatBytes,
} from "./tlv.ts";
import { mintCookie, takeCookie } from "./auth-store.ts";
import { decodeOutgoingImText, encodeIncomingIm } from "./icbm.ts";
import { readLocalStorage } from "../../../../platform/storage.ts";
import { promiseFrom } from "../../../../std/promise.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

const BOS_HOST = "10.0.2.1";
const BOS_PORT = 5190;

// Family 0x13 SSI
const FG_SSI = 0x0013;

function dbg(...args: unknown[]): void {
  if (readLocalStorage("yore.buzz.oscarDebug") === "1") console.log("[buzz-oscar]", ...args);
}

function aimNick(name: string): string {
  // AIM screen names: letters/numbers; keep short.
  return (
    sanitizeNick(name)
      .replace(/[^A-Za-z0-9]/g, "")
      .slice(0, 16) || "user"
  );
}

function roastPassword(password: string): Uint8Array {
  const key = "Tic/Toc";
  const out = new Uint8Array(password.length);
  for (let i = 0; i < password.length; i++) {
    out[i] = password.charCodeAt(i) ^ key.charCodeAt(i % key.length);
  }
  return out;
}

export function handleOscarConnection(socket: TcpConn): Promise<void> {
  return promiseFrom(() => {
    const surface = connSurface(socket);
    let seq = 0;
    let authed = false;
    let screenName = "";
    let identity: GuestIdentity | null = null;
    let nickMap = new Map<string, NickEntry>();
    let release: (() => void) | null = null;
    let closed = false;
    const joinedChats = new Map<string, number>(); // slug → room id
    let nextChatId = 1;
    const authKey = new Uint8Array(64);
    crypto.getRandomValues(authKey);

    const sendFlap = (channel: number, payload: Uint8Array) => {
      seq = (seq + 1) & 0xffff;
      surface.write(encodeFlap(channel, seq, payload));
    };
    const sendSnac = (
      family: number,
      subtype: number,
      payload: Uint8Array = new Uint8Array(0),
      reqId = 0,
    ) => {
      dbg("→ SNAC", family.toString(16), subtype.toString(16), "len", payload.length, "req", reqId);
      sendFlap(FLAP_CH_SNAC, encodeSnac(family, subtype, 0, reqId, payload));
    };

    const refreshNicks = () => {
      const me = identity?.signingPubkey;
      nickMap = buildNickMap(getRoster(), me);
      const host = hostIdentity();
      if (host?.signingPubkey && host.signingPubkey !== me) {
        const hostNick = aimNick(host.screenName || "host");
        if (![...nickMap.values()].some((e) => e.pubkey === host.signingPubkey)) {
          nickMap.set(hostNick.toLowerCase(), {
            nick: hostNick,
            pubkey: host.signingPubkey,
            screenName: host.screenName || hostNick,
          });
        }
      }
    };

    const handlers = {
      get identity(): GuestIdentity {
        if (!identity) throw new Error("oscar: identity not ready");
        return identity;
      },
      onIm(fromPubkey: string, fromScreen: string, text: string) {
        if (!authed) return;
        refreshNicks();
        const entry = [...nickMap.values()].find((e) => e.pubkey === fromPubkey);
        const from = aimNick(entry?.screenName || fromScreen);
        // SNAC 04,07 channel-msg-to-client.
        const cookie = crypto.getRandomValues(new Uint8Array(8));
        sendSnac(FG_ICBM, 0x0007, encodeIncomingIm(from, text, cookie));
        dbg("→ IM from", from, text.slice(0, 40));
      },
      onChat(slug: string, fromPubkey: string, fromScreen: string, text: string) {
        const roomId = joinedChats.get(slug);
        if (roomId == null) return;
        if (identity && fromPubkey === identity.signingPubkey) return;
        const from = aimNick(fromScreen);
        const nameBytes = enc.encode(from);
        const msgBytes = enc.encode(`<HTML><BODY>${escapeHtml(text)}</BODY></HTML>`);
        // SNAC 0E,06 chat message
        sendSnac(
          FG_CHAT,
          0x0006,
          concatBytes(
            u16be(roomId),
            u16be(3),
            Uint8Array.of(nameBytes.length),
            nameBytes,
            encodeTlv(0x0001, msgBytes),
          ),
        );
      },
      onRoster() {
        if (!authed) return;
        pushBuddyArrivals();
      },
    };

    function escapeHtml(s: string): string {
      return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    }

    function pushBuddyArrivals(): void {
      refreshNicks();
      for (const e of nickMap.values()) {
        const name = aimNick(e.screenName);
        const nb = enc.encode(name);
        // SNAC 03,0b user online
        sendSnac(
          FG_BUDDY,
          0x000b,
          concatBytes(
            Uint8Array.of(nb.length),
            nb,
            u16be(0),
            u16be(1),
            encodeTlv(0x0001, u16be(0x0050)),
          ),
        );
      }
    }

    function sendAuthSuccess(name: string): void {
      const { cookie, identity: guest } = mintCookie(name);
      const bos = `${BOS_HOST}:${String(BOS_PORT)}`;
      // SNAC 17,03 login reply — success TLVs
      const payload = encodeTlvs([
        { type: 0x0001, value: enc.encode(guest.screenName) },
        { type: 0x0005, value: enc.encode(bos) },
        { type: 0x0006, value: cookie },
        { type: 0x0011, value: u32be((Date.now() / 1000) | 0) },
      ]);
      sendSnac(FG_BUCP, 0x0003, payload);
      dbg("auth ok → BOS", bos, "as", guest.screenName, "pubkey", guest.signingPubkey.slice(0, 12));
      // Close auth connection; client reconnects with cookie.
      sendFlap(FLAP_CH_CLOSE, new Uint8Array(0));
      surface.close();
    }

    async function enterBos(name: string, guest: GuestIdentity): Promise<void> {
      screenName = name;
      identity = guest;
      let releaseBridge: () => void;
      try {
        releaseBridge = await acquireBridge(handlers);
      } catch (e) {
        dbg("BOS acquireBridge failed", e);
        surface.close();
        return;
      }
      // The client may hang up while the bridge is still coming up; onClose had
      // no release to call then (see the IRC session).
      if (closed) {
        releaseBridge();
        identity = null;
        return;
      }
      release = releaseBridge;
      authed = true;
      refreshNicks();

      // Host versions (01,03)
      const families = [
        FG_OSERVICE,
        FG_LOCATE,
        FG_BUDDY,
        FG_ICBM,
        FG_PRIVACY,
        FG_SSI,
        FG_CHAT_NAV,
        FG_CHAT,
        FG_BUCP,
      ];
      const famPayload = new Uint8Array(families.length * 2);
      for (const [i, family] of families.entries()) {
        famPayload[i * 2] = (family >> 8) & 0xff;
        famPayload[i * 2 + 1] = family & 0xff;
      }
      sendSnac(FG_OSERVICE, 0x0003, famPayload);

      // Own info (01,0f)
      const selfName = enc.encode(aimNick(name));
      sendSnac(
        FG_OSERVICE,
        0x000f,
        concatBytes(Uint8Array.of(selfName.length), selfName, u16be(0), u16be(0)),
      );

      dbg("BOS session for", name);
    }

    async function onSnac(family: number, subtype: number, payload: Uint8Array, reqId: number) {
      dbg("SNAC", family.toString(16), subtype.toString(16), "len", payload.length);

      // ── Auth (BUCP) ──
      if (family === FG_BUCP && subtype === 0x0006) {
        // Signon query — reply with auth key
        sendSnac(FG_BUCP, 0x0007, concatBytes(u16be(authKey.length), authKey), reqId);
        return;
      }
      if (family === FG_BUCP && subtype === 0x0002) {
        // Login request — accept any password. Screen name is TLV 0x01.
        let name = "";
        const tlvs = decodeTlvs(payload);
        const tName = findTlv(tlvs, 0x0001);
        if (tName) name = tlvString(tName);
        if (!name && payload.length > 1) {
          const nlen = payload[0];
          if (nlen !== undefined && nlen > 0 && nlen < 32 && 1 + nlen <= payload.length) {
            name = dec.decode(payload.subarray(1, 1 + nlen));
          }
        }
        name = aimNick(name || "Guest");
        sendAuthSuccess(name);
        return;
      }

      if (!authed) return;

      // ── OSERVICE ──
      if (family === FG_OSERVICE && subtype === 0x0017) {
        // Client versions — ack with 01,18
        sendSnac(FG_OSERVICE, 0x0018, payload, reqId);
        return;
      }
      if (family === FG_OSERVICE && subtype === 0x0006) {
        // One generous rate class. The client needs this reply before it sends
        // CLIENT_ONLINE; an empty class list leaves AIM waiting at sign-on.
        sendSnac(
          FG_OSERVICE,
          0x0007,
          concatBytes(
            u16be(1), // class count
            u16be(1), // class ID
            u32be(80), // window
            u32be(2500), // clear
            u32be(2000), // alert
            u32be(1500), // limit
            u32be(800), // disconnect
            u32be(6000), // current
            u32be(6000), // max
            u32be(0), // last time
            Uint8Array.of(0), // state
            u16be(1), // member group ID
            u16be(0), // no restricted SNACs
          ),
          reqId,
        );
        return;
      }
      if (family === FG_OSERVICE && subtype === 0x0008) {
        // Rate change subscription
        return;
      }
      if (family === FG_OSERVICE && subtype === 0x000e) {
        // Self info request
        const selfName = enc.encode(aimNick(screenName));
        sendSnac(
          FG_OSERVICE,
          0x000f,
          concatBytes(Uint8Array.of(selfName.length), selfName, u16be(0), u16be(0)),
          reqId,
        );
        return;
      }
      if (family === FG_OSERVICE && subtype === 0x0002) {
        // Client ready
        pushBuddyArrivals();
        return;
      }

      // ── Locate ──
      if (family === FG_LOCATE && subtype === 0x0002) {
        sendSnac(
          FG_LOCATE,
          0x0003,
          encodeTlvs(
            [1, 2, 3, 4, 5].map((type) => ({
              type,
              value: u16be(1000),
            })),
          ),
          reqId,
        );
        return;
      }
      if (family === FG_LOCATE && subtype === 0x0004) {
        // Set info / away — TLV 0x0004 away message
        const tlvs = decodeTlvs(payload);
        const away = findTlv(tlvs, 0x0004);
        if (away && identity) {
          const msg = tlvString(away);
          if (msg) await setGuestStatus(identity, "away", msg);
          else await setGuestStatus(identity, "available", "");
        }
        return;
      }

      // ── Buddy ──
      if (family === FG_BUDDY && subtype === 0x0002) {
        sendSnac(
          FG_BUDDY,
          0x0003,
          encodeTlvs(
            [1, 2, 3, 4].map((type) => ({
              type,
              value: u16be(100),
            })),
          ),
          reqId,
        );
        return;
      }
      if (family === FG_BUDDY && subtype === 0x0004) {
        // Add buddy — ignore (presence comes from roster)
        return;
      }

      // ── ICBM ──
      if (family === FG_ICBM && subtype === 0x0004) {
        // Request ICBM parameters.
        sendSnac(
          FG_ICBM,
          0x0005,
          concatBytes(u16be(20), u32be(0x1f), u16be(8000), u16be(999), u16be(999), u32be(0)),
          reqId,
        );
        return;
      }
      if (family === FG_ICBM && subtype === 0x0002) {
        sendSnac(
          FG_ICBM,
          0x0005,
          concatBytes(u16be(20), u32be(0x1f), u16be(8000), u16be(999), u16be(999), u32be(0)),
          reqId,
        );
        return;
      }
      if (family === FG_ICBM && subtype === 0x0006) {
        // Channel message to host (outgoing IM)
        let o = 8; // skip cookie
        if (o >= payload.length) return;
        const high = payload[o],
          low = payload[o + 1];
        if (high === undefined || low === undefined) return;
        const channel = (high << 8) | low;
        o += 2;
        const nlen = payload[o++];
        if (nlen === undefined) return;
        const toName = dec.decode(payload.subarray(o, o + nlen));
        o += nlen;
        const tlvs = decodeTlvs(payload.subarray(o));
        let text = "";
        const msgTlv = findTlv(tlvs, 0x0002) || findTlv(tlvs, 0x0005);
        if (msgTlv) text = decodeOutgoingImText(msgTlv.value);
        text = text.trim();
        if (!text) return;
        refreshNicks();
        const entry =
          resolveAimNick(nickMap, toName) ||
          [...nickMap.values()].find(
            (e) => aimNick(e.screenName).toLowerCase() === toName.toLowerCase(),
          );
        if (!entry) {
          dbg("IM to unknown", toName);
          return;
        }
        if (identity && (await sendImToPubkey(identity, entry.pubkey, text))) {
          // 04,01: it did not reach them ("not logged in", the nearest AIM has).
          sendSnac(FG_ICBM, 0x0001, u16be(0x0004), reqId);
          return;
        }
        // echo ack 04,0c
        sendSnac(FG_ICBM, 0x000c, payload.subarray(0, 8 + 2 + 1 + nlen));
        void channel;
        return;
      }

      // ── SSI / Feedbag ──
      if (family === FG_SSI && subtype === 0x0002) {
        const maxByClass = new Uint8Array(25 * 2);
        const classLimits: [number, number][] = [
          [0, 61],
          [1, 61],
          [2, 100],
          [3, 100],
          [4, 1],
          [5, 1],
          [6, 50],
          [9, 3],
          [13, 128],
          [14, 255],
          [15, 20],
          [16, 200],
          [17, 1],
          [19, 1],
          [20, 200],
          [24, 4],
        ];
        for (const [id, max] of classLimits) maxByClass.set(u16be(max), id * 2);
        sendSnac(
          FG_SSI,
          0x0003,
          encodeTlvs([
            { type: 0x0003, value: u16be(200) },
            { type: 0x0004, value: maxByClass },
            ...[0x0005, 0x0006, 0x0007, 0x0008, 0x0009, 0x000a, 0x000c, 0x000d].map((type) => ({
              type,
              value: u16be(200),
            })),
            { type: 0x000e, value: u16be(100) },
          ]),
          reqId,
        );
        return;
      }
      if (family === FG_SSI && (subtype === 0x0004 || subtype === 0x0005)) {
        const group = enc.encode("Buddies");
        const rootData = encodeTlv(0x00c8, u16be(1));
        const root = concatBytes(
          u16be(0),
          u16be(0),
          u16be(0),
          u16be(1),
          u16be(rootData.length),
          rootData,
        );
        const host = hostIdentity();
        const hostName = host ? enc.encode(aimNick(host.screenName || "Buzz")) : null;
        const groupData = hostName ? encodeTlv(0x00c8, u16be(1)) : new Uint8Array(0);
        const buddies = concatBytes(
          u16be(group.length),
          group,
          u16be(1),
          u16be(0),
          u16be(1),
          u16be(groupData.length),
          groupData,
        );
        const hostBuddy = hostName
          ? concatBytes(u16be(hostName.length), hostName, u16be(1), u16be(1), u16be(0), u16be(0))
          : null;
        sendSnac(
          FG_SSI,
          0x0006,
          concatBytes(
            Uint8Array.of(0),
            u16be(hostBuddy ? 3 : 2),
            root,
            buddies,
            ...(hostBuddy ? [hostBuddy] : []),
            u32be(1),
          ),
          reqId,
        );
        return;
      }
      if (family === FG_SSI && subtype === 0x0007) {
        // Activate SSI
        sendSnac(FG_SSI, 0x000f, new Uint8Array(0), reqId);
        pushBuddyArrivals();
        return;
      }

      // ── Privacy ──
      if (family === FG_PRIVACY && subtype === 0x0002) {
        sendSnac(
          FG_PRIVACY,
          0x0003,
          encodeTlvs(
            [1, 2, 3].map((type) => ({
              type,
              value: u16be(100),
            })),
          ),
          reqId,
        );
        return;
      }

      // ── Chat nav ──
      if (family === FG_CHAT_NAV && subtype === 0x0002) {
        sendSnac(FG_CHAT_NAV, 0x0003, encodeTlvs([{ type: 0x0002, value: u8max() }]), reqId);
        return;
      }
      if (family === FG_CHAT_NAV && subtype === 0x0008) {
        // Create/join room request — exchange(2) + name
        let o = 0;
        const exchange =
          o + 2 <= payload.length
            ? (checkedInvariant(payload[o], "OSCAR exchange high byte") << 8) |
              checkedInvariant(payload[o + 1], "OSCAR exchange low byte")
            : 4;
        o += 2;
        const nlen = payload[o++] || 0;
        const roomName = dec.decode(payload.subarray(o, o + nlen)) || "lobby";
        const slug = roomName.toLowerCase().replace(/[^a-z0-9_-]+/g, "") || "lobby";
        const roomId = nextChatId++;
        joinedChats.set(slug, roomId);
        await joinBridgeRoom(slug, handlers);
        // 0D,09 room info
        const rb = enc.encode(roomName);
        sendSnac(
          FG_CHAT_NAV,
          0x0009,
          concatBytes(
            u16be(exchange || 4),
            Uint8Array.of(rb.length),
            rb,
            u16be(0),
            encodeTlv(0x00d0, u16be(roomId)),
            encodeTlv(0x006a, enc.encode(String(roomId))),
            encodeTlv(0x00c9, u16be(0)),
          ),
          reqId,
        );
        dbg("chat join", slug, "id", roomId);
        return;
      }

      // ── Chat ──
      if (family === FG_CHAT && subtype === 0x0005) {
        // Outgoing chat message
        if (payload.length < 4) return;
        const roomId =
          (checkedInvariant(payload[0], "OSCAR room high byte") << 8) |
          checkedInvariant(payload[1], "OSCAR room low byte");
        const tlvs = decodeTlvs(payload.subarray(2));
        const msgTlv = findTlv(tlvs, 0x0001);
        let text = msgTlv ? tlvString(msgTlv) : "";
        text = text.replace(/<[^>]+>/g, "").trim();
        let slug = "";
        for (const [s, id] of joinedChats) if (id === roomId) slug = s;
        if (slug && text && identity) await sendBridgeChat(identity, slug, text);
        return;
      }
    }

    function u8max(): Uint8Array {
      return u16be(10);
    }

    function resolveAimNick(map: Map<string, NickEntry>, name: string): NickEntry | null {
      const want = name.toLowerCase();
      for (const e of map.values()) {
        if (aimNick(e.screenName).toLowerCase() === want) return e;
        if (e.nick.toLowerCase() === want) return e;
      }
      return null;
    }

    // FLAP channel-1 legacy login (AIM 3/4 style)
    async function onFlapNew(payload: Uint8Array): Promise<void> {
      // The channel-1 payload begins with the OSCAR protocol version. Clients
      // may send it alone, or prepend it to the login/cookie TLVs.
      if (
        payload.length >= 4 &&
        payload[0] === 0 &&
        payload[1] === 0 &&
        payload[2] === 0 &&
        payload[3] === 1
      ) {
        payload = payload.subarray(4);
        if (!payload.length) return;
      }
      dbg("channel-1 TLVs", payload.length, Array.from(payload.subarray(0, 8)));
      const tlvs = decodeTlvs(payload);
      const cookieTlv = findTlv(tlvs, 0x0006);
      if (cookieTlv) {
        const rec = takeCookie(cookieTlv.value);
        if (!rec) {
          dbg("bad cookie");
          surface.close();
          return;
        }
        await enterBos(rec.screenName, rec.identity);
        return;
      }
      const nameTlv = findTlv(tlvs, 0x0001);
      if (nameTlv) {
        // Legacy roasted-password login — accept any
        const name = aimNick(tlvString(nameTlv));
        void roastPassword;
        sendAuthSuccess(name);
      }
    }

    const parser = createFlapParser((frame) => {
      void (async () => {
        try {
          if (frame.channel === FLAP_CH_NEW) {
            await onFlapNew(frame.payload);
          } else if (frame.channel === FLAP_CH_SNAC) {
            const snac = decodeSnac(frame.payload);
            if (snac) await onSnac(snac.family, snac.subtype, snac.payload, snac.reqId);
          } else if (frame.channel === FLAP_CH_KEEPALIVE) {
            sendFlap(FLAP_CH_KEEPALIVE, new Uint8Array(0));
          } else if (frame.channel === FLAP_CH_CLOSE) {
            surface.close();
          }
        } catch (e) {
          dbg("frame handler error", e);
        }
      })();
    });

    surface.onData((chunk) => {
      parser.push(chunk);
    });
    surface.onClose(() => {
      closed = true;
      dbg("closed", screenName);
      const slugs = [...joinedChats.keys()];
      joinedChats.clear();
      void (async () => {
        for (const slug of slugs) {
          try {
            await leaveBridgeRoom(slug, handlers, { silent: true });
          } catch (e) {
            dbg("leave on close failed", slug, e);
          }
        }
        // No release yet means BOS sign-on is still in flight; enterBos
        // releases the bridge when it lands and needs the identity to do it.
        if (!release) return;
        release();
        release = null;
        identity = null;
      })();
    });

    // Server hello
    sendFlap(FLAP_CH_NEW, u32be(1));
    dbg("hello sent");
  });
}
