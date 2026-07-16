// js/apps/terminal/term-protocol.js — VT protocol helpers shared by the two
// renderer wrappers (§6 of docs/terminal.md).
//
// Why this exists: ghostty-web only acts on a handful of escape features for
// STRING input, and we always write raw Uint8Array bytes — so its OSC/title
// detection never fires, and although its Zig engine *tracks* the mouse/focus
// DECSET modes (queryable via getMode()), the JS wrapper never emits the
// corresponding reports back to the program. xterm.js does all of this
// natively, so these helpers are used by the ghostty wrapper; the xterm wrapper
// wires the equivalent through xterm's own registerOscHandler / linkHandler /
// native mouse+focus reporting.

const enc = new TextEncoder();

// ── Streaming OSC scanner ──────────────────────────────────────────────────
// Parse OSC sequences out of a byte stream that may split a single sequence
// across write() chunks: ESC ] <code> ; <payload> (BEL | ESC \). Calls
// handler(code, payload, terminator) for each completed OSC — `code` is the
// leading numeric arg as a string ("0","2","7","8","10","11","52",…),
// `payload` is everything after the first ";" (UTF-8 decoded; "" when the OSC
// has no ";" at all, e.g. a bare `OSC 104`), and `terminator` is the BEL or
// ST ("\x07" / "\x1b\\") that ended it — query responses echo the requester's
// form. Returns a stateful scan(bytes) closure; one per terminal so the
// cross-chunk state doesn't bleed between tabs.
//
// `onBell` (optional) fires for each BEL byte OUTSIDE an OSC sequence — i.e. a
// real audible bell, not the BEL that terminates an OSC. The ghostty wrapper
// needs this because ghostty-web's own bell event fires on ANY 0x07 in a write
// chunk, so the shell's BEL-terminated title/cwd reports would ring it at
// every prompt (beep + flash the moment the terminal opens).
export function createOscScanner(handler: { (code: string, payload: string, terminator: string): void; (code: string, payload: string, terminator: string): void; (code: any, payload: any): number; (): void; (code: any, payload: any): number; (code: any, payload: any, term: any): number; (code: any, payload: any): number; (code: any, payload: any): number; (arg0: string, arg1: string, arg2: any): void; }, onBell: { (): void; (): number; (): number; (): number; (): number; (): void; }) {
  let state = 0; // 0 normal · 1 after ESC · 2 in payload · 3 ESC inside payload (maybe ST)
  let buf: any[] | Iterable<number> = [];
  const flush = (terminator: string) => {
    const s = new TextDecoder().decode(new Uint8Array(buf));
    const i = s.indexOf(";");
    if (i >= 0) handler(s.slice(0, i), s.slice(i + 1), terminator);
    else if (s) handler(s, "", terminator);
    buf = [];
  };
  return function scan(bytes: string | any[]) {
    for (let k = 0; k < bytes.length; k++) {
      const b = bytes[k];
      if (state === 0) {
        if (b === 0x1b) state = 1;
        else if (b === 0x07) onBell?.();
      } else if (state === 1) {
        state = b === 0x5d ? 2 : 0;
        if (state === 2) buf = [];
      } else if (state === 2) {
        if (b === 0x07) {
          // BEL terminates
          flush("\x07");
          state = 0;
        } else if (b === 0x1b)
          state = 3; // maybe ST (ESC \)
        else if (buf.length < 8192) buf.push(b); // cap guards a runaway/binary payload
      } else if (b === 0x5c) {
        // ESC \ = ST terminates
        flush("\x1b\\");
        state = 0;
      } else state = 2; // lone ESC mid-OSC: ignore it, keep collecting
    }
  };
}

// OSC 7 carries the cwd as a file URL (`file://host/Path`); return just the
// path. Falls back to the raw payload if it isn't a file URL.
export function pathFromOsc7(payload: string | URL) {
  try {
    const u = new URL(payload);
    if (u.protocol === "file:") return decodeURIComponent(u.pathname) || payload;
  } catch {
    /* not a URL */
  }
  return payload;
}

// OSC 52 is `<selection>;<base64>` (selection = c/p/…); decode the clipboard
// text. Returns null for the "?" read-query form (we don't answer clipboard
// reads — that'd let any program exfiltrate the user's clipboard).
export function textFromOsc52(payload: string | string[]) {
  const semi = payload.indexOf(";");
  if (semi < 0) return null;
  const data = payload.slice(semi + 1);
  if (data === "?" || data === "") return null;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

// ── Desktop notifications ───────────────────────────────────────────────────
// Three escape conventions a program can use to raise a desktop notification:
//   • OSC 9   ; <body>                      (iTerm2 / ConEmu growl)
//   • OSC 777 ; notify ; <title> ; <body>   (urxvt)
//   • OSC 99  ; <metadata> ; <payload>      (kitty — richer; see below)
// The first two are single-shot (parseSimpleNotification, pure); kitty's OSC 99
// can split title/body across commands and base64/chunk them, so it needs the
// stateful assembler. Both yield a { title?, body? } the app maps onto notify().

/**
 * Parse a single-shot notification OSC (9 or 777). Returns { title?, body? }
 * (at least one set) or null when it isn't a notification we surface.
 * @returns {{ title?: string, body?: string } | null}
 */
export function parseSimpleNotification(code: string, payload: string): { title?: string; body?: string; } | null {
  if (code === "9") {
    // iTerm2: the whole payload is the message body. (ConEmu overloads OSC 9
    // with numeric subcommands — 9;4 progress, … — which we don't special-case;
    // the common, portable form is a plain message.)
    return payload ? { body: payload } : null;
  }
  if (code === "777") {
    // urxvt: OSC 777 ; notify ; <title> ; <body>. Body may itself contain ';'.
    const parts = payload.split(";");
    if (parts[0] !== "notify") return null;
    const title = parts[1] || "";
    const body = parts.slice(2).join(";");
    if (!title && !body) return null;
    return { title: title || undefined, body: body || undefined };
  }
  return null;
}

function decodeBase64(data: string) {
  return new TextDecoder().decode(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
}

/**
 * kitty desktop-notification assembler (OSC 99). A notification can arrive as
 * several OSC 99 commands sharing an identifier (i=…): title and body may be
 * sent separately (p=title / p=body; payload type defaults to title), each
 * payload may be base64 (e=1), and a payload may be chunked across commands
 * (d=0 = more to come, d=1 or absent = done). Feed each command's (metadata,
 * payload) to the returned closure; it calls onComplete({ title?, body? }) once
 * a notification finishes. Stateful — one per terminal, like createOscScanner.
 * @param {(n: { title?: string, body?: string }) => void} onComplete
 */
export function createKittyNotifications(onComplete: (n: { title?: string; body?: string; }) => void) {
  const pending = new Map(); // id -> { title: string, body: string }
  return function handle(metadata: string, payload: any) {
    const meta = {};
    for (const kv of metadata.split(":")) {
      const eq = kv.indexOf("=");
      if (eq > 0) meta[kv.slice(0, eq)] = kv.slice(eq + 1);
    }
    const id = meta.i || "";
    // Payload type: title (the default), body, or something we don't render
    // (icon, buttons, …) — the latter still completes the id but adds no text.
    const field = meta.p === "body" ? "body" : meta.p && meta.p !== "title" ? null : "title";
    let text = payload;
    if (meta.e === "1") {
      try {
        text = decodeBase64(payload);
      } catch {
        text = "";
      }
    }
    const rec = pending.get(id) || { title: "", body: "" };
    if (field) rec[field] += text;
    pending.set(id, rec);
    const done = !("d" in meta) || meta.d === "" || meta.d === "1";
    if (done) {
      pending.delete(id);
      if (rec.title || rec.body)
        onComplete({ title: rec.title || undefined, body: rec.body || undefined });
    }
  };
}

// ── Mouse reports ───────────────────────────────────────────────────────────
// Encode a mouse event the way xterm does, so a program that enabled mouse
// tracking gets the same bytes it would from a real terminal. `sgr` picks the
// modern SGR (1006) encoding (coordinate-unbounded, distinguishes press/release)
// over the legacy X10 form. col/row are 1-based. button: 0=left 1=middle
// 2=right; wheel up/down come in as 64/65. type: "down"|"up"|"move"|"wheel".
export function encodeMouse({ type, button = 0, col, row, shift, alt, ctrl, sgr }) {
  let cb = button;
  if (type === "move") cb += 32; // motion flag (1002 drag / 1003 any-motion)
  if (shift) cb += 4;
  if (alt) cb += 8;
  if (ctrl) cb += 16;
  if (sgr) return enc.encode(`\x1b[<${cb};${col};${row}${type === "up" ? "m" : "M"}`);
  // Legacy X10: release is button 3; coordinates are a single byte (offset 32),
  // so they saturate at 223 — SGR is preferred whenever the program enables it.
  if (type === "up") cb |= 0b11;
  const c = Math.min(col, 223);
  const r = Math.min(row, 223);
  return enc.encode("\x1b[M" + String.fromCharCode(32 + cb, 32 + c, 32 + r));
}

// DECSET mouse-tracking mode the program currently has on, or 0 if none.
// 1003 (any-motion) ⊃ 1002 (button-event/drag) ⊃ 1000 (press/release only).
export function mouseTrackingMode(getMode: { (m: number): boolean; (m: number): boolean; (m: number): boolean; (m: number): boolean; (arg0: number): any; }) {
  if (getMode(1003)) return 1003;
  if (getMode(1002)) return 1002;
  if (getMode(1000)) return 1000;
  return 0;
}
