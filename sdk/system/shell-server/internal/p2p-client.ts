// Client side: offer a remote shell to a serving peer; return a ShellSession
// duplex for the Terminal `remote` provider.

import { ensureOnline } from "../../yorenet.ts";
import { loadOrCreate } from "../../identity/internal/keys.ts";
import { signSystem } from "../../identity/internal/system-signature.ts";
import { getIdentitySync } from "../../neighbors/identity.ts";
import { getTrystero, SELF } from "../../yorenet/internal/fabric.ts";
import {
  start as startLobby,
  getActions,
  findPeerByPubkey,
  getRoster,
  getUnproven,
  isProven,
  isStarted,
} from "./lobby.ts";
import { UNPROVEN } from "../../yorenet/internal/peer-proof.ts";
import { clientLive, onDecide } from "./p2p-wire.ts";
import { dbg, describeKey, PUBKEY_RE } from "./debug.ts";
import { verifyDecision } from "./auth.ts";
import { PROTOCOL_VERSION, OFFER_TAG, offerFields, type DecidePayload } from "./protocol.ts";
import type { ShellSession } from "./types.ts";

const pending = new Map<
  string,
  {
    resolve: (d: DecidePayload) => void;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    reqId: string;
    peerId: string;
    pubkey: string;
  }
>();

let decideWired = false;

function ensureDecideWire() {
  if (decideWired) return;
  onDecide((payload, transportPeerId) => {
    const message: unknown = payload;
    if (!isDecidePayload(message)) {
      dbg("decide reject", "malformed");
      return;
    }
    const wait = pending.get(message.reqId);
    if (!wait) {
      dbg("decide reject", "no pending request");
      return;
    }
    const self = getTrystero().selfId;
    const from = transportPeerId === SELF ? self : transportPeerId;
    void verifyDecision(message, from, self, wait.pubkey, wait.reqId).then((valid) => {
      if (!valid || from !== wait.peerId || pending.get(message.reqId) !== wait) {
        if (valid && from !== wait.peerId) dbg("decide reject", from, "unexpected transport peer");
        return;
      }
      if (transportPeerId !== SELF && !isProven(from, wait.pubkey)) {
        dbg("decide reject", from, "not proven to be the host");
        return;
      }
      clearTimeout(wait.timer);
      pending.delete(message.reqId);
      wait.resolve(message);
    });
  });
  decideWired = true;
}

function isDecidePayload(value: unknown): value is DecidePayload {
  return (
    typeof value === "object" &&
    value !== null &&
    "v" in value &&
    typeof value.v === "number" &&
    "reqId" in value &&
    typeof value.reqId === "string" &&
    "ok" in value &&
    typeof value.ok === "boolean" &&
    (!("sid" in value) || value.sid === undefined || typeof value.sid === "string") &&
    (!("error" in value) || value.error === undefined || typeof value.error === "string") &&
    "sig" in value &&
    typeof value.sig === "string"
  );
}

/** What the codes of a refusal say here. Anything else a computer may answer is
 *  its own text, and stays out of the terminal. */
const REFUSED: ReadonlyMap<string | undefined, string> = new Map([
  ["EDISABLED", "Remote Shell is off on that computer."],
  ["EDENIED", "That computer did not allow it."],
  ["EBUSY", "That computer is still answering another request. Try again later."],
  ["EBADOFFER", "That computer could not verify this one. Try again."],
  ["EFAIL", "The shell did not start on that computer. Try again."],
  [UNPROVEN.old.toCaller, "This computer needs a newer Yore. Update it, or reload the page."],
  [UNPROVEN.failed.toCaller, "That computer could not verify this one. Try again."],
]);

function reqId() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

/**
 * Open a remote ash session on the peer identified by system pubkey.
 * Ensures the network + shell lobby are up first.
 */
export async function openRemoteSession(opts: {
  pubkey: string;
  winsize?: { cols: number; rows: number };
}): Promise<ShellSession> {
  // Log the RAW value before normalizing: a stray character, an ellipsis from
  // a copied hint, or a wrong-shaped key is only visible before trim/lowercase.
  dbg("connect requested:", describeKey(opts.pubkey));
  const pubkey = (opts.pubkey || "").trim().toLowerCase();
  if (!PUBKEY_RE.test(pubkey)) {
    dbg("connect rejected — normalized:", describeKey(pubkey));
    throw new Error("That is not a computer's key. A key is 64 characters, 0-9 and a-f.");
  }

  await ensureOnline();
  if (!isStarted()) await startLobby();
  ensureDecideWire();

  let peerId = findPeerByPubkey(pubkey);
  if (!peerId) {
    dbg("peer not in roster yet, waiting up to 5s; roster:", getRoster());
    for (let i = 0; i < 20 && !peerId; i++) {
      await new Promise((r) => setTimeout(r, 250));
      peerId = findPeerByPubkey(pubkey);
    }
  }
  dbg("peer resolved:", peerId ?? "(none)");
  if (!peerId) {
    const unproven = getUnproven().find((rec) => rec.pubkey === pubkey);
    if (unproven) throw new Error(UNPROVEN[unproven.standing].reason);
    throw new Error("Can't find that computer. Is it online, with Remote Shell on?");
  }

  const actions = getActions();
  if (!actions) throw new Error("YoreNet is not connected. Try again.");

  const cols = opts.winsize?.cols ?? 80;
  const rows = opts.winsize?.rows ?? 24;
  const id = await loadOrCreate();
  const offerId = reqId();

  const decide = await new Promise<DecidePayload>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(offerId);
      reject(new Error("That computer did not answer. Try again."));
    }, 60_000);
    pending.set(offerId, { resolve, reject, timer, reqId: offerId, peerId, pubkey });
    const offer = {
      v: PROTOCOL_VERSION,
      reqId: offerId,
      pubkey: id.nostrPubkey,
      screenName: id.screenName,
    };
    const self = getTrystero().selfId;
    void signSystem(id.nostrPubkey, OFFER_TAG, offerFields(offer, self, peerId))
      .then((sig) => actions.sendOffer({ ...offer, cols, rows, sig }, peerId))
      .catch((error: unknown) => {
        clearTimeout(timer);
        pending.delete(offerId);
        reject(error instanceof Error ? error : new Error(String(error)));
      });
  });

  if (!decide.ok || !decide.sid) {
    dbg("host declined:", decide.error || "denied");
    throw new Error(REFUSED.get(decide.error) ?? "That computer refused the connection.");
  }
  dbg("session open, sid:", decide.sid);

  return attachClientSession(decide.sid, peerId, pubkey);
}

function attachClientSession(sid: string, peerId: string, pubkey: string): ShellSession {
  const actions = getActions();
  if (!actions) throw new Error("YoreNet is not connected. Try again.");
  if (!isProven(peerId, pubkey))
    throw new Error("The connection to that computer has ended. Try again.");
  let onDataCb: ((b: Uint8Array) => void) | null = null;
  let closed = false;

  const hangupLocal = (why?: string) => {
    if (closed) return;
    if (why) onDataCb?.(new TextEncoder().encode(`\r\n${why}\r\n`));
    closed = true;
    clientLive.delete(sid);
  };

  clientLive.set(sid, {
    peerId,
    pubkey,
    push(b) {
      onDataCb?.(b);
    },
    hangup: hangupLocal,
  });

  return {
    write(bytes) {
      if (closed || !isProven(peerId, pubkey)) return;
      actions.sendData(bytes, peerId, { v: PROTOCOL_VERSION, sid });
    },
    onData(cb) {
      onDataCb = cb;
    },
    resize(cols, rows) {
      if (closed) return;
      actions.sendResize({ v: PROTOCOL_VERSION, sid, cols, rows }, peerId);
    },
    kill() {
      if (closed) return;
      try {
        actions.sendHangup({ v: PROTOCOL_VERSION, sid }, peerId);
      } catch {
        /* */
      }
      hangupLocal();
    },
  };
}

/** Serving peers currently announcing (for pickers / menus). This computer is
 *  one of them where a process apart from this one gives the shell. */
export function listRemoteShells() {
  const own = getIdentitySync()?.pubkey;
  return getRoster().filter(({ pubkey }) => pubkey !== own);
}

/** Those that have not proven the key they announce, and what is said of them:
 *  connecting to one fails with the reason. */
export function listUnprovenShells(): { hostname: string; pubkey: string; unproven: string }[] {
  return getUnproven().map(({ hostname, pubkey, standing }) => ({
    hostname,
    pubkey,
    unproven: UNPROVEN[standing].label,
  }));
}
