// ctl-vsock.js — the /Ctl desktop-control bridge over AF_VSOCK (nix-wasm#10
// option 3, #66, nix-wasm#60 Phase 2). This is the SOLE /Ctl transport: it
// replaced the bespoke 9P `aname` mount, which was retired once the guest agent
// (`pcctl`) shipped in a republished channel image (mirroring how trans_cb was
// retired only after virtio-9p booted). The guest drives the desktop with
// `pcctl open <app>` / `notify <text>` / `clipget` / `clipset <text>`.
//
// vsock is a byte STREAM (unlike the old 9P file-per-command model), so /Ctl needs
// its own framing. The wire protocol — defined here, on the pc side, since pc
// owns the /Ctl consumer + protocol (the nix-wasm transport substrate imposes no
// port or message format) — is a simple length-prefixed request/response:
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
// so this module loads headless under `bun test`. The host transport device
// (vendor/linux-wasm/runtime/virtio/vsock-device.js, VsockVirtioDevice) is
// handed in via the `vsock.onReady(device)` boot hook in kernel-service.js.

// The fixed well-known vsock port the guest /Ctl agent connects to on the host
// (VMADDR_CID_HOST = 2). The nix-wasm device accepts any port; pc pins this one.
export const CTL_PORT = 1024;

const enc = new TextEncoder();
const dec = new TextDecoder();

function concat(a, b) {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** Frame a response: "<status> <len>\n" + payload bytes. */
function frameResponse(status, payloadStr) {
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
async function dispatch(verb, text, seams) {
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
export function handleCtlConnection(conn, seams) {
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

/**
 * Install the /Ctl vsock service on a host VsockVirtioDevice: listen on CTL_PORT
 * and bind each guest-initiated connection to the /Ctl protocol. Called from the
 * `vsock.onReady(device)` boot hook. Returns a teardown fn that stops listening.
 * @param {{ listen: (port: number, cb: (conn: any) => void) => any, unlisten?: (port: number) => any }} device
 * @param {CtlSeams} seams
 * @param {{ port?: number }} [opts]
 * @returns {() => void}
 */
export function serveCtlVsock(device, seams, opts = {}) {
  const port = opts.port ?? CTL_PORT;
  device.listen(port, (conn) => handleCtlConnection(conn, seams));
  return () => device.unlisten?.(port);
}
