// protocol.js — the /Ctl desktop-control protocol (sdk/lib/emulator/internal/guest-ctl), shared by
// every guest transport. A guest drives the desktop with `pcctl open <app>` /
// `notify <text>` / `clipget` / `clipset <text>` (or a hand-rolled client —
// the protocol is nc-able). Two transports bind it:
//   • vsock.js — AF_VSOCK, the wasm Linux guest (nix-wasm#10 option 3, #66).
//     Replaced the bespoke 9P `aname` mount once the `pcctl` agent shipped.
//   • tcp.js — a vnet TCP listener on the gateway, for Machines (v86) guests
//     and anything else with a plain TCP stack.
// This module is the transport-NEUTRAL core: framing + verb dispatch over a
// generic connection surface (onData/write/onClose/close).
//
// Both transports are byte STREAMS (unlike the old 9P file-per-command model),
// so /Ctl needs its own framing. The wire protocol — defined here, on the pc
// side, since pc owns the /Ctl consumer + protocol (the transport substrates
// impose no port or message format) — is a simple length-prefixed
// request/response:
//
//   request : "<VERB> <payloadLen>\n" + <payloadLen> bytes of payload
//   response: "<OK|ERR> <payloadLen>\n" + <payloadLen> bytes of payload
//
// The header line is ASCII up to the first '\n'; the payload that follows is
// binary-safe (length-prefixed), so clipboard text containing newlines round-
// trips intact. A connection is long-lived and may pipeline many requests; the
// host replies to each in arrival order.
//
//   VERB     payload (request)        response payload
//   OPEN     app id OR a path         (empty)         — launch app / open path
//   NOTIFY   notification text        (empty)         — post a desktop toast
//   CLIPGET  (empty)                  clipboard text  — read pc's clipboard
//   CLIPSET  new clipboard text       (empty)         — set pc's clipboard
//   CAGET    (empty)                  CA cert PEM     — read local TLS Root CA
//
// Empty OPEN/NOTIFY payloads are no-ops (matching the 9P device's truncate-
// artifact handling); CLIPSET with an empty payload clears the clipboard (it is
// a data node, taken literally). A handler that throws → an ERR reply carrying
// the message; the connection stays open for the next request.
//
// Desktop seams are passed in, never imported; this loads headless under
// `bun test`. Opt-in tracing: localStorage["yore.guestCtl.debug"] = "1".
// It records lifecycle/byte counts, never clipboard contents.

import { readLocalStorage } from "../../../../platform/storage.ts";

let nextTraceId = 0;

// The fixed well-known /Ctl port, shared by both transports: the vsock port the
// wasm Linux guest's agent connects to (VMADDR_CID_HOST = 2; the nix-wasm
// device accepts any port, pc pins this one) AND the TCP port on the vnet
// gateway. One number so a future dual-transport pcctl needs no per-transport
// config.
export const CTL_PORT = 1024;

const enc = new TextEncoder();
const dec = new TextDecoder();

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** Frame a response: "<status> <len>\n" + payload bytes. */
function frameResponse(status: string, payloadStr: string) {
  const payload = enc.encode(payloadStr || "");
  return concat(enc.encode(`${status} ${String(payload.length)}\n`), payload);
}

/**
 * The /Ctl seams the desktop injects (open/clipboard/notify): read generates,
 * write acts. Provided by the Linux app (apps/linux/index.js).
 */
export interface CtlSeams {
  openApp: (id: string) => unknown;
  openPath: (p: string) => unknown;
  isAppId: (s: string) => boolean;
  getClipboard: () => unknown;
  setClipboard: (s: string) => unknown;
  notify: (s: string) => unknown;
  /** Optional: return the per-profile Yore Local CA certificate PEM for guest trust stores. */
  getCaCert?: () => unknown;
}

/** Run one parsed request against the seams; return the framed reply bytes. */
async function dispatch(verb: string, text: string, seams: CtlSeams) {
  try {
    switch (verb) {
      case "OPEN": {
        const a = text.trim();
        if (a) await (seams.isAppId(a) ? seams.openApp(a) : seams.openPath(a));
        return frameResponse("OK", "");
      }
      case "NOTIFY": {
        const t = text.trim();
        if (t) await seams.notify(t);
        return frameResponse("OK", "");
      }
      case "CLIPGET": {
        const v = await seams.getClipboard();
        // /Ctl defines clipboard payloads by native string coercion, including foreign values.
        // oxlint-disable-next-line typescript/no-base-to-string
        return frameResponse("OK", v == null ? "" : String(v));
      }
      case "CLIPSET": {
        await seams.setClipboard(text); // empty clears (data node, literal)
        return frameResponse("OK", "");
      }
      case "CAGET": {
        if (!seams.getCaCert) return frameResponse("ERR", "local CA unavailable");
        const pem = await seams.getCaCert();
        // oxlint-disable-next-line typescript/no-base-to-string
        return frameResponse("OK", pem == null ? "" : String(pem));
      }
      default:
        return frameResponse("ERR", `unknown verb: ${verb}`);
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return frameResponse("ERR", msg);
  }
}

interface CtlConnection {
  onData: (cb: (b: Uint8Array) => void) => unknown;
  write: (b: Uint8Array) => unknown;
  onClose?: (cb: () => void) => unknown;
  close?: () => unknown;
}

/**
 * Bind a single VsockConnection to the /Ctl protocol: accumulate guest→host
 * bytes, parse complete frames, dispatch to the seams, and write framed replies
 * in arrival order. Exported for unit tests (drive it with a fake conn).
 */
export function handleCtlConnection(conn: CtlConnection, seams: CtlSeams) {
  const traceId = ++nextTraceId;
  const trace = (stage: string, facts: object = {}) => {
    if (readLocalStorage("yore.guestCtl.debug") === "1")
      console.debug("[guest-ctl]", traceId, stage, JSON.stringify(facts));
  };
  trace("connected");
  let buf: Uint8Array = new Uint8Array(0);
  let draining = false;
  let closed = false;
  const isClosed = (): boolean => closed;

  conn.onClose?.(() => {
    closed = true;
    trace("closed", { buffered: buf.length, draining });
  });

  conn.onData((chunk) => {
    trace("received", { bytes: chunk.length });
    buf = concat(buf, chunk);
    drain().catch((error: unknown) => {
      console.error("[guest-ctl] reply failed", error);
    });
  });

  // Pull the next complete frame out of `buf`, or null if more bytes are needed.
  // Returns { verb, text } on success, or { error } on a malformed header (the
  // caller tears the connection down — a desync is unrecoverable on a stream).
  function takeFrame(): { error: string | null; verb: string; text: string } | null {
    const nl = buf.indexOf(0x0a);
    if (nl < 0) return null; // header line incomplete
    const header = dec.decode(buf.subarray(0, nl));
    const sp = header.indexOf(" ");
    const verb = (sp < 0 ? header : header.slice(0, sp)).trim();
    const lenStr = sp < 0 ? "0" : header.slice(sp + 1).trim();
    const len = Number(lenStr);
    if (!verb || !Number.isInteger(len) || len < 0) {
      return {
        error: `malformed /Ctl frame header: ${JSON.stringify(header)}`,
        verb: "",
        text: "",
      };
    }
    const start = nl + 1;
    if (buf.length < start + len) return null; // payload incomplete — wait
    const text = dec.decode(buf.subarray(start, start + len));
    buf = buf.slice(start + len);
    return { error: null, verb, text };
  }

  async function drain() {
    if (draining) return;
    draining = true;
    try {
      let frame: ReturnType<typeof takeFrame>;
      while (!closed && (frame = takeFrame())) {
        if (frame.error) {
          try {
            conn.write(frameResponse("ERR", frame.error));
          } catch {}
          conn.close?.();
          closed = true;
          return;
        }
        const started = performance.now();
        trace("dispatch", { verb: frame.verb, bytes: frame.text.length });
        const reply = await dispatch(frame.verb, frame.text, seams);
        trace("reply", {
          verb: frame.verb,
          bytes: reply.length,
          elapsed: performance.now() - started,
          closed,
        });
        if (isClosed()) return;
        conn.write(reply);
      }
    } finally {
      draining = false;
    }
  }
}
