// Host side of P2P remote shell: consent on offer, open ash, stream bytes.

import { SELF } from "../../yorenet/internal/fabric.ts";
import { confirmDialog } from "../../dialog.ts";
import { getActions } from "./lobby.ts";
import { acceptConnection } from "./sessions.ts";
import { getServingEnabledSync } from "../config.ts";
import { hostLive, onOffer } from "./p2p-wire.ts";
import { PROTOCOL_VERSION, type OfferPayload } from "./protocol.ts";
import type { ByteSurface } from "./types.ts";

let started = false;
let unsub: (() => void) | null = null;
let nextSid = 1;

export function start() {
  if (started) return;
  if (!getActions()) return;
  unsub = onOffer(handleOffer);
  started = true;
}

export function stop() {
  started = false;
  unsub?.();
  unsub = null;
  for (const row of hostLive.values()) row.hangup();
  hostLive.clear();
}

async function handleOffer(payload: OfferPayload, peerId: string | typeof SELF) {
  const actions = getActions();
  if (!actions || !payload || payload.v !== PROTOCOL_VERSION || !payload.reqId) return;

  const reject = (error: string) => {
    actions.sendDecide({ v: PROTOCOL_VERSION, reqId: payload.reqId, ok: false, error }, peerId);
  };

  if (!getServingEnabledSync()) {
    reject("EDISABLED");
    return;
  }

  const who =
    (payload.screenName && String(payload.screenName).trim()) ||
    (typeof payload.pubkey === "string" ? payload.pubkey.slice(0, 12) + "…" : "a peer");

  let ok = false;
  try {
    // Screen modal by design: this arrives UNBIDDEN from the network. A sheet on
    // some window could be minimized or hidden behind others, and the user would
    // never see a request to hand out a shell on their computer.
    ok = !!(await confirmDialog(`${who} wants a remote shell on this Yore computer.`, {
      title: "Remote shell",
      okLabel: "Allow",
      cancelLabel: "Deny",
    }));
  } catch {
    ok = false;
  }
  if (!ok) {
    reject("EDENIED");
    return;
  }

  const sid = `p2p-${nextSid++}`;
  try {
    await acceptP2pSession({
      sid,
      peerId: String(peerId),
      pubkey: typeof payload.pubkey === "string" ? payload.pubkey : String(peerId),
      cols: payload.cols || 80,
      rows: payload.rows || 24,
    });
  } catch (err) {
    console.warn("[shell-server] p2p accept failed:", err);
    reject("EFAIL");
    return;
  }

  actions.sendDecide({ v: PROTOCOL_VERSION, reqId: payload.reqId, ok: true, sid }, peerId);
}

async function acceptP2pSession(opts: {
  sid: string;
  peerId: string;
  pubkey: string;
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
    },
    write(bytes) {
      if (closed) return;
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
    cols: opts.cols,
    rows: opts.rows,
    wrapSurface: async (surf, session) => {
      sessionResize = (cols, rows) => session.resize(cols, rows);
      return surf;
    },
  });
}
