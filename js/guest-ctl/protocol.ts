// protocol.js — the /Ctl desktop-control protocol (js/guest-ctl), shared by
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
//
// Empty OPEN/NOTIFY payloads are no-ops (matching the 9P device's truncate-
// artifact handling); CLIPSET with an empty payload clears the clipboard (it is
// a data node, taken literally). A handler that throws → an ERR reply carrying
// the message; the connection stays open for the next request.
//
// Pure + dependency-injected (the desktop seams are passed in, never imported),
// so this module loads headless under `bun test`.

// The fixed well-known /Ctl port, shared by both transports: the vsock port the
// wasm Linux guest's agent connects to (VMADDR_CID_HOST = 2; the nix-wasm
// device accepts any port, pc pins this one) AND the TCP port on the vnet
// gateway. One number so a future dual-transport pcctl needs no per-transport
// config.
export const CTL_PORT = 1024;

const enc = new TextEncoder();
const dec = new TextDecoder();

function concat(a: string | any[] | ArrayLike<number>, b: string | any[] | ArrayLike<number>) {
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
  return concat(enc.encode(`${status} ${payload.length}\n`), payload);
}

/**
 * The /Ctl seams the desktop injects (open/clipboard/notify): read generates,
 * write acts. Provided by the Linux app (js/apps/linux/index.js).
 * @typedef {{
 *   openApp: (id: string) => any, openPath: (p: string) => any,
 *   isAppId: (s: string) => boolean,
 *   getClipboard: () => any, setClipboard: (s: string) => any,
 *   notify: (s: string) => any,
 * }} CtlSeams
 */

/** Run one parsed request against the seams; return the framed reply bytes. */
async function dispatch(verb: string, text: string, seams: { isAppId: (arg0: any) => any; openApp: (arg0: any) => any; openPath: (arg0: any) => any; notify: (arg0: any) => any; getClipboard: () => any; setClipboard: (arg0: any) => any; }) {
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
        return frameResponse("OK", v == null ? "" : String(v));
      }
      case "CLIPSET": {
        await seams.setClipboard(text); // empty clears (data node, literal)
        return frameResponse("OK", "");
      }
      default:
        return frameResponse("ERR", `unknown verb: ${verb}`);
    }
  } catch (e) {
    return frameResponse("ERR", String((e && e.message) || e));
  }
}

/**
 * Bind a single VsockConnection to the /Ctl protocol: accumulate guest→host
 * bytes, parse complete frames, dispatch to the seams, and write framed replies
 * in arrival order. Exported for unit tests (drive it with a fake conn).
 * @param {{ onData: (cb: (b: Uint8Array) => void) => any, write: (b: Uint8Array) => any, onClose?: (cb: () => void) => any, close?: () => any }} conn
 * @param {CtlSeams} seams
 */
export function handleCtlConnection(conn: { onData: (cb: (b: Uint8Array) => void) => any; write: (b: Uint8Array) => any; onClose?: (cb: () => void) => any; close?: () => any; }, seams: CtlSeams) {
  let buf = new Uint8Array(0);
  let draining = false;
  let closed = false;

  conn.onClose?.(() => {
    closed = true;
  });

  conn.onData((chunk) => {
    buf = concat(buf, chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
    drain();
  });

  // Pull the next complete frame out of `buf`, or null if more bytes are needed.
  // Returns { verb, text } on success, or { error } on a malformed header (the
  // caller tears the connection down — a desync is unrecoverable on a stream).
  function takeFrame() {
    const nl = buf.indexOf(0x0a);
    if (nl < 0) return null; // header line incomplete
    const header = dec.decode(buf.subarray(0, nl));
    const sp = header.indexOf(" ");
    const verb = (sp < 0 ? header : header.slice(0, sp)).trim();
    const lenStr = sp < 0 ? "0" : header.slice(sp + 1).trim();
    const len = Number(lenStr);
    if (!verb || !Number.isInteger(len) || len < 0) {
      return { error: `malformed /Ctl frame header: ${JSON.stringify(header)}` };
    }
    const start = nl + 1;
    if (buf.length < start + len) return null; // payload incomplete — wait
    const text = dec.decode(buf.subarray(start, start + len));
    buf = buf.slice(start + len);
    return { verb, text };
  }

  async function drain() {
    if (draining) return;
    draining = true;
    try {
      let frame;
      while (!closed && (frame = takeFrame())) {
        if (frame.error) {
          try {
            conn.write(frameResponse("ERR", frame.error));
          } catch {}
          conn.close?.();
          closed = true;
          return;
        }
        const reply = await dispatch(frame.verb, frame.text, seams);
        if (closed) return;
        conn.write(reply);
      }
    } finally {
      draining = false;
    }
  }
}
