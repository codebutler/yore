// Host side of P2P remote shell: consent on offer, open ash, stream bytes.

import { promiseFrom } from "../../../std/promise.ts";
import { getTrystero, SELF } from "../../yorenet/internal/fabric.ts";
import { loadOrCreate } from "../../identity/internal/keys.ts";
import { signSystem, verifySystem } from "../../identity/internal/system-signature.ts";
import { askPeer } from "../../yorenet/internal/peer-request.ts";
import { access } from "./access.ts";
import { UNPROVEN } from "../../yorenet/internal/peer-proof.ts";
import { getActions, isProven, provenKey } from "./lobby.ts";
import { acceptConnection } from "./sessions.ts";
import { getServingEnabledSync } from "../config.ts";
import { hostLive, onOffer } from "./p2p-wire.ts";
import {
  PROTOCOL_VERSION,
  OFFER_TAG,
  DECIDE_TAG,
  offerFields,
  decideFields,
  newSessionId,
  validRequestId,
  type OfferPayload,
  type DecidePayload,
} from "./protocol.ts";
import { dbg } from "./debug.ts";
import type { ByteSurface } from "./types.ts";

let started = false;
let unsub: (() => void) | null = null;
/** Offers already answered (by caller peer and request id), so a resent
 *  offer is not asked about twice. */
const seenOffers = new Map<string, number>();
/** The callers the user is being asked about, by key. */
const asking = new Set<string>();
/** At most this many at a time; more are told that the computer is busy. */
const ASK_AT_ONCE = 3;
const PUBKEY = /^[0-9a-f]{64}$/;
const SIG = /^[0-9a-f]{128}$/;

function isOfferPayload(value: unknown): value is OfferPayload {
  return (
    typeof value === "object" &&
    value !== null &&
    "v" in value &&
    typeof value.v === "number" &&
    "reqId" in value &&
    typeof value.reqId === "string" &&
    "pubkey" in value &&
    typeof value.pubkey === "string" &&
    "sig" in value &&
    typeof value.sig === "string" &&
    "cols" in value &&
    typeof value.cols === "number" &&
    "rows" in value &&
    typeof value.rows === "number" &&
    (!("screenName" in value) ||
      value.screenName === undefined ||
      value.screenName === null ||
      typeof value.screenName === "string")
  );
}

export function start() {
  if (started) return;
  if (!getActions()) return;
  unsub = onOffer((payload, peerId) => {
    void handleOffer(payload, peerId).catch((error: unknown) => {
      console.warn("[shell-server] offer handler failed:", error);
    });
  });
  started = true;
}

export function stop() {
  started = false;
  unsub?.();
  unsub = null;
  for (const row of hostLive.values()) row.hangup();
  hostLive.clear();
}

async function handleOffer(payload: unknown, peerId: string | typeof SELF) {
  const actions = getActions();
  if (!actions) return;
  if (!isOfferPayload(payload)) {
    dbg("offer reject", peerId, "malformed offer");
    return;
  }
  if (payload.v !== PROTOCOL_VERSION) {
    dbg("offer reject", peerId, "version");
    return;
  }
  if (!validRequestId(payload.reqId)) {
    dbg("offer reject", peerId, "malformed request id");
    return;
  }

  const sendDecision = async (decision: Omit<DecidePayload, "sig">) => {
    const id = await loadOrCreate();
    const self = getTrystero().selfId;
    const to = peerId === SELF ? self : peerId;
    const sig = await signSystem(id.nostrPubkey, DECIDE_TAG, decideFields(decision, self, to));
    actions.sendDecide({ ...decision, sig }, peerId);
  };
  const reject = async (error: string) => {
    await sendDecision({ v: PROTOCOL_VERSION, reqId: payload.reqId, ok: false, error });
  };

  if (!getServingEnabledSync()) {
    await reject("EDISABLED");
    return;
  }

  // Only a signed offer is asked about: the trust and block lists are keyed
  // on the pubkey, so it must be the caller's own.
  if (
    typeof payload.pubkey !== "string" ||
    !PUBKEY.test(payload.pubkey) ||
    typeof payload.sig !== "string" ||
    !SIG.test(payload.sig)
  ) {
    dbg("offer reject", peerId, "malformed");
    await reject("EBADOFFER");
    return;
  }
  const self = getTrystero().selfId;
  const from = peerId === SELF ? self : peerId;
  const screenName =
    typeof payload.screenName === "string" ? payload.screenName.trim().slice(0, 64) : "";
  const signed = await verifySystem(
    payload.pubkey,
    OFFER_TAG,
    offerFields({ ...payload, screenName: payload.screenName ?? null }, from, self),
    payload.sig,
  ).catch(() => false);
  if (!signed) {
    dbg("offer reject", peerId, "bad signature");
    await reject("EBADOFFER");
    return;
  }
  // Signed by the key's owner is not sent by it: that is what the proof says.
  if (peerId !== SELF) {
    const proven = await provenKey(peerId);
    if (!("key" in proven) || proven.key !== payload.pubkey) {
      dbg("offer reject", peerId, "not proven");
      await reject(UNPROVEN["why" in proven ? proven.why : "failed"].toCaller);
      return;
    }
  }
  const now = Date.now();
  for (const [key, expires] of seenOffers) if (expires < now) seenOffers.delete(key);
  const seen = `${from}:${payload.reqId}`;
  if (seenOffers.has(seen)) {
    dbg("offer reject", peerId, "replay");
    return;
  }
  seenOffers.set(seen, now + 120_000);

  const asks = access.decide(payload.pubkey, "shell") === "ask";
  if (asks && (asking.has(payload.pubkey) || asking.size >= ASK_AT_ONCE)) {
    dbg("offer reject", peerId, "busy");
    await reject("EBUSY");
    return;
  }
  let answer: Awaited<ReturnType<typeof askPeer>> = "deny";
  if (asks) asking.add(payload.pubkey);
  try {
    // A floating dialog, not a screen modal: the person keeps working while
    // they decide. It comes up centered and on top, so it is seen; trusted
    // and blocked requesters are answered without one.
    answer = await askPeer(access, {
      pubkey: payload.pubkey,
      name: screenName,
      grant: "shell",
      title: "Remote Shell",
      wants: "open a remote shell on this Yore computer",
    });
  } catch {
    answer = "deny";
  } finally {
    if (asks) asking.delete(payload.pubkey);
  }
  if (answer !== "allow") {
    await reject("EDENIED");
    return;
  }

  // The person may have thought about it for long.
  if (peerId !== SELF && !isProven(peerId, payload.pubkey)) return;

  const sid = newSessionId();
  try {
    await acceptP2pSession({
      sid,
      peerId: from,
      pubkey: typeof payload.pubkey === "string" ? payload.pubkey : String(peerId),
      name: screenName,
      cols: payload.cols || 80,
      rows: payload.rows || 24,
    });
  } catch (err) {
    console.warn("[shell-server] p2p accept failed:", err);
    await reject("EFAIL");
    return;
  }

  try {
    await sendDecision({ v: PROTOCOL_VERSION, reqId: payload.reqId, ok: true, sid });
  } catch (error) {
    hostLive.get(sid)?.hangup();
    throw error;
  }
}

async function acceptP2pSession(opts: {
  sid: string;
  peerId: string;
  pubkey: string;
  name: string;
  cols: number;
  rows: number;
}): Promise<void> {
  const actions = getActions();
  if (!actions) throw new Error("lobby not started");

  let sessionResize: ((cols: number, rows: number) => void) | null = null;
  let onData: ((b: Uint8Array) => void) | null = null;
  let onClose: (() => void) | null = null;
  let closed = false;

  const finish = () => {
    if (closed) return;
    closed = true;
    hostLive.delete(opts.sid);
    onClose?.();
  };

  hostLive.set(opts.sid, {
    peerId: opts.peerId,
    pubkey: opts.pubkey,
    push(b) {
      if (!closed) onData?.(b);
    },
    hangup: finish,
    resize(cols, rows) {
      sessionResize?.(cols, rows);
    },
  });

  const surface: ByteSurface = {
    onData(cb) {
      onData = cb;
    },
    onClose(cb) {
      onClose = cb;
      // The caller went while its shell was being opened.
      if (closed) cb();
    },
    write(bytes) {
      if (closed || !isProven(opts.peerId, opts.pubkey)) return;
      actions.sendData(bytes, opts.peerId, { v: PROTOCOL_VERSION, sid: opts.sid });
    },
    close() {
      if (closed) return;
      try {
        actions.sendHangup({ v: PROTOCOL_VERSION, sid: opts.sid }, opts.peerId);
      } catch {
        /* */
      }
      finish();
    },
  };

  await acceptConnection({
    surface,
    transport: "p2p",
    peer: opts.pubkey,
    name: opts.name,
    cols: opts.cols,
    rows: opts.rows,
    wrapSurface: (surf, session) => {
      return promiseFrom(() => {
        sessionResize = (cols, rows) => {
          session.resize(cols, rows);
        };
        return surf;
      });
    },
  });
  if (!hostLive.has(opts.sid)) throw new Error("the shell ended while it was opened");
}
