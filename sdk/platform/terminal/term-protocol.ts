// Byte-stream protocol helpers, independent of a VT engine or renderer.
// Host effects are dispatched by createTerminalProtocol below; vendor adapters
// only report complete OSCs, bells, and the parser's current prompt position.
import { createPromptMarks, parseOsc133 } from "./term-marks.ts";
import type { TerminalNotification } from "../renderer/terminal-surface-contract.ts";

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
export function createOscScanner(
  handler: (code: string, payload: string, terminator: string, end: number) => void,
  onBell?: () => void,
) {
  let state = 0; // 0 normal · 1 after ESC · 2 in payload · 3 ESC inside payload (maybe ST)
  let buf: number[] = [];
  const flush = (terminator: string, end: number) => {
    const s = new TextDecoder().decode(new Uint8Array(buf));
    const i = s.indexOf(";");
    if (i >= 0) handler(s.slice(0, i), s.slice(i + 1), terminator, end);
    else if (s) handler(s, "", terminator, end);
    buf = [];
  };
  return function scan(bytes: Uint8Array | number[]) {
    for (let k = 0; k < bytes.length; k++) {
      const b = bytes[k];
      if (b === undefined) continue;
      if (state === 0) {
        if (b === 0x1b) state = 1;
        else if (b === 0x07) onBell?.();
      } else if (state === 1) {
        state = b === 0x5d ? 2 : 0;
        if (state === 2) buf = [];
      } else if (state === 2) {
        if (b === 0x07) {
          // BEL terminates
          flush("\x07", k + 1);
          state = 0;
        } else if (b === 0x1b)
          state = 3; // maybe ST (ESC \)
        else if (buf.length < 8192) buf.push(b); // cap guards a runaway/binary payload
      } else if (b === 0x5c) {
        // ESC \ = ST terminates
        flush("\x1b\\", k + 1);
        state = 0;
      } else state = 2; // lone ESC mid-OSC: ignore it, keep collecting
    }
  };
}

// OSC 7 carries the cwd as a file URL (`file://host/Path`); return just the
// path. Falls back to the raw payload if it isn't a file URL.
export function pathFromOsc7(payload: string): string {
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
export function textFromOsc52(payload: string) {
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
export function parseSimpleNotification(
  code: string,
  payload: string,
): { title?: string; body?: string } | null {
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
export function createKittyNotifications(
  onComplete: (n: { title?: string; body?: string }) => void,
) {
  const pending = new Map<string, { title: string; body: string }>();
  return function handle(metadata: string, payload: string) {
    const meta: Record<string, string> = {};
    for (const kv of metadata.split(":")) {
      const eq = kv.indexOf("=");
      if (eq > 0) meta[kv.slice(0, eq)] = kv.slice(eq + 1);
    }
    const id = meta.i || "";
    // Payload type: title (the default), body, or something we don't render
    // (icon, buttons, …) — the latter still completes the id but adds no text.
    const field: "title" | "body" | null =
      meta.p === "body" ? "body" : meta.p && meta.p !== "title" ? null : "title";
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
/** xterm's buttons 8 and 9: 3 is no button, and a wheel has 64 and 65. */
const BACK = 128;
const FORWARD = 129;

/** Project the shared PointerEvent-style held-button mask into VT button codes. */
export function heldMouseButton(buttons: number): number {
  if (buttons & 0b111) return buttons & 1 ? 0 : buttons & 4 ? 1 : 2;
  return buttons & 8 ? BACK : buttons & 16 ? FORWARD : 3;
}

// Encode a mouse event the way xterm does, so a program that enabled mouse
// tracking gets the same bytes it would from a real terminal. `sgr` picks the
// modern SGR (1006) encoding (coordinate-unbounded, distinguishes press/release)
// over the legacy X10 form. col/row are 1-based. button: 0=left 1=middle
// 2=right 3=back 4=forward; wheel up/down come in as 64/65; a move's is
// heldMouseButton's. type: "down"|"up"|"move"|"wheel".
export function encodeMouse({
  type,
  button = 0,
  col,
  row,
  shift,
  alt,
  ctrl,
  sgr,
}: {
  type: "down" | "up" | "move" | "wheel";
  button?: number;
  col: number;
  row: number;
  shift?: boolean;
  alt?: boolean;
  ctrl?: boolean;
  sgr?: boolean;
}) {
  let cb = button;
  if (type === "down" || type === "up") cb = button === 3 ? BACK : button === 4 ? FORWARD : button;
  if (type === "move") cb += 32; // motion flag (1002 drag / 1003 any-motion)
  if (shift) cb += 4;
  if (alt) cb += 8;
  if (ctrl) cb += 16;
  if (sgr)
    return enc.encode(
      `\x1b[<${String(cb)};${String(col)};${String(row)}${type === "up" ? "m" : "M"}`,
    );
  // Legacy X10: release is button 3; coordinates are a single byte (offset 32),
  // so they saturate at 223 — SGR is preferred whenever the program enables it.
  if (type === "up") cb = (cb & 0b11100) | 0b11;
  const c = Math.min(col, 223);
  const r = Math.min(row, 223);
  return Uint8Array.of(0x1b, 0x5b, 0x4d, 32 + cb, 32 + c, 32 + r);
}

// DECSET mouse-tracking mode the program currently has on, or 0 if none.
// 1003 (any-motion) ⊃ 1002 (button-event/drag) ⊃ 1000 (press/release only).
export function mouseTrackingMode(getMode: (m: number) => boolean) {
  if (getMode(1003)) return 1003;
  if (getMode(1002)) return 1002;
  if (getMode(1000)) return 1000;
  return 0;
}

/** One session's host-facing OSC policy, including prompt state and chunked
 * notifications. Colors, hyperlinks and VT modes stay with the VT engine.
 * prompt() runs at the parser position, and tracks a model-owned mark ID when
 * the engine has reflow/trim observations to report via marks.relocate(). */
export function createTerminalProtocol(events: {
  title(text: string): void;
  cwd(path: string): void;
  clipboard(text: string): void;
  notify(notification: TerminalNotification): void;
  bell(): void;
  prompt(): { line: number; track?: (id: number) => void } | null;
}) {
  const marks = createPromptMarks();
  const kitty = createKittyNotifications(events.notify.bind(events));
  return {
    marks,
    bell: events.bell.bind(events),
    osc(code: string, payload: string): void {
      if (code === "0" || code === "2") events.title(payload);
      else if (code === "7") events.cwd(pathFromOsc7(payload));
      else if (code === "52") {
        const text = textFromOsc52(payload);
        if (text !== null) events.clipboard(text);
      } else if (code === "133") {
        const action = parseOsc133(payload);
        if (action?.kind === "prompt") {
          const position = events.prompt();
          if (position) {
            const id = marks.prompt(position.line);
            position.track?.(id);
          }
        } else if (action?.kind === "start") marks.commandStart();
        else if (action?.kind === "end") marks.commandEnd(action.status);
      } else if (code === "99") {
        const semi = payload.indexOf(";");
        kitty(semi < 0 ? "" : payload.slice(0, semi), semi < 0 ? "" : payload.slice(semi + 1));
      } else {
        const notification = parseSimpleNotification(code, payload);
        if (notification) events.notify(notification);
      }
    },
  };
}

/** For synchronous VT engines: observe host OSCs after the bytes through
 * their terminator have landed. This keeps prompt coordinates independent
 * of transport chunk boundaries. Neither scanner nor VT is reset per write. */
export function createProtocolWriter(
  write: (bytes: Uint8Array) => void,
  protocol: Pick<ReturnType<typeof createTerminalProtocol>, "osc" | "bell">,
): (bytes: Uint8Array) => void {
  let current: Uint8Array = new Uint8Array();
  let offset = 0;
  const scan = createOscScanner((code, payload, _terminator, end) => {
    write(current.subarray(offset, end));
    offset = end;
    protocol.osc(code, payload);
  }, protocol.bell);
  return (bytes) => {
    current = bytes;
    offset = 0;
    scan(bytes);
    if (offset < bytes.length) write(bytes.subarray(offset));
    current = new Uint8Array();
  };
}
