import { requiredValue as checkedInvariant } from "../../../platform/required-value.ts";
// Minimal real telnetd (RFC 854 / 1073 NAWS) for vnet :23.
//
// Speaks enough IAC that stock `telnet`, BusyBox telnet, and Wine telnet.exe
// get a usable shell against the gateway. Non-goal: linemode, environ, full
// option matrix — anything we don't care about is rejected with WONT/DONT.
//
// Leaf module: pure byte transforms + a surface wrapper. bun-testable with
// no VFS / workers / DOM.

import type { ByteSurface, ShellSession } from "./types.ts";

export const TELNET_PORT = 23;

// RFC 854 commands
const IAC = 255;
const DONT = 254;
const DO = 253;
const WONT = 252;
const WILL = 251;
const SB = 250;
const SE = 240;

// Options we care about
const OPT_ECHO = 1;
const OPT_SGA = 3;
const OPT_NAWS = 31;

function cmd(cmdByte: number, opt: number): Uint8Array {
  return new Uint8Array([IAC, cmdByte, opt]);
}

/** Initial negotiation the server sends on connect. */
export function telnetGreeting(): Uint8Array {
  // WILL ECHO — server echoes (our ash LD already does); client should not.
  // WILL SGA  — suppress go-ahead (character-at-a-time).
  // DO NAWS   — please send window size.
  const out = new Uint8Array(9);
  out.set(cmd(WILL, OPT_ECHO), 0);
  out.set(cmd(WILL, OPT_SGA), 3);
  out.set(cmd(DO, OPT_NAWS), 6);
  return out;
}

export interface TelnetParserHooks {
  /** Raw (non-IAC) bytes for the shell. */
  onData(bytes: Uint8Array): void;
  /** Reply bytes to send to the client (negotiations). */
  onReply(bytes: Uint8Array): void;
  /** NAWS window size from the client. */
  onNaws?(cols: number, rows: number): void;
}

/**
 * Stateful telnet byte parser. Feed TCP chunks; get clean data + replies.
 * Exported for unit tests.
 */
export function createTelnetParser(hooks: TelnetParserHooks): {
  feed(chunk: Uint8Array): void;
} {
  /** 0 = data, 1 = saw IAC, 2 = saw WILL/WONT/DO/DONT, 3 = SB, 4 = SB+IAC */
  let state = 0;
  let pendingCmd = 0;
  let sbOpt = 0;
  const sbBuf: number[] = [];

  function reject(opt: number, wasDo: boolean) {
    // Client said DO X → we WONT X. Client said WILL X → we DONT X.
    hooks.onReply(cmd(wasDo ? WONT : DONT, opt));
  }

  function handleNegotiate(command: number, opt: number) {
    if (command === DO) {
      if (opt === OPT_ECHO || opt === OPT_SGA) {
        // Already advertised WILL; no further reply needed (avoid loops).
        return;
      }
      reject(opt, true);
      return;
    }
    if (command === DONT) {
      // Client doesn't want something we offered — stay quiet.
      return;
    }
    if (command === WILL) {
      if (opt === OPT_NAWS) {
        // We already sent DO NAWS; subnegotiation will follow.
        return;
      }
      reject(opt, false);
      return;
    }
    if (command === WONT) {
      return;
    }
  }

  function handleSb() {
    if (sbOpt === OPT_NAWS && sbBuf.length >= 4) {
      const cols =
        ((checkedInvariant(sbBuf[0], "required sbBuf[0]") << 8) |
          checkedInvariant(sbBuf[1], "required sbBuf[1]")) >>>
        0;
      const rows =
        ((checkedInvariant(sbBuf[2], "required sbBuf[2]") << 8) |
          checkedInvariant(sbBuf[3], "required sbBuf[3]")) >>>
        0;
      if (cols > 0 && rows > 0 && cols < 10000 && rows < 10000) {
        hooks.onNaws?.(cols, rows);
      }
    }
    sbBuf.length = 0;
  }

  return {
    feed(chunk: Uint8Array) {
      const data: number[] = [];
      for (let i = 0; i < chunk.length; i++) {
        const b = checkedInvariant(chunk[i], "required chunk[i]");
        if (state === 0) {
          if (b === IAC) state = 1;
          else data.push(b);
          continue;
        }
        if (state === 1) {
          // After IAC
          if (b === IAC) {
            data.push(IAC); // escaped 0xFF
            state = 0;
          } else if (b === WILL || b === WONT || b === DO || b === DONT) {
            pendingCmd = b;
            state = 2;
          } else if (b === SB) {
            state = 3;
            sbOpt = -1;
            sbBuf.length = 0;
          } else {
            // NOP / breaks / etc. — ignore
            state = 0;
          }
          continue;
        }
        if (state === 2) {
          handleNegotiate(pendingCmd, b);
          state = 0;
          continue;
        }
        if (state === 3) {
          // First byte of SB is the option
          if (sbOpt < 0) {
            sbOpt = b;
          } else if (b === IAC) {
            state = 4;
          } else {
            sbBuf.push(b);
          }
          continue;
        }
        if (state === 4) {
          if (b === SE) {
            handleSb();
            state = 0;
          } else if (b === IAC) {
            sbBuf.push(IAC);
            state = 3;
          } else {
            // Unexpected — drop subneg
            sbBuf.length = 0;
            state = 0;
          }
        }
      }
      if (data.length) hooks.onData(new Uint8Array(data));
    },
  };
}

/**
 * Fallback: how long to hold shell→wire after the IAC greeting when the
 * client never negotiates (raw TCP / netcat). Prefer releasing on the first
 * client byte — see wrapTelnetSurface.
 *
 * Flynn's MacTCP client TCPRcvs whatever is queued. When IAC negotiation and
 * the BusyBox banner share one segment, Flynn paints every other character of
 * the banner (`uyo 13… ul-nsel(s)` instead of `BusyBox… built-in shell (ash)`).
 * A short timer flushes the banner onto still-unread IAC whenever Flynn's first
 * poll is slower than the timer (`got=18` = 9 IAC + `\n\nBusyBox`). Flynn only
 * sends WILL/DO *after* telnet_process of the greeting, so the first client
 * byte means the IAC-only Rcv already completed — safe to release the banner
 * as a later segment (`got=9`, then `got≈68`).
 */
// Flynn reads IAC within a few hundred ms but often never sends WILL/DO, so a
// long fallback left the banner stuck and the UI looked blank. ~300ms is enough
// for the IAC-only Rcv now that duplicate SOCK_CONNECT (got=18) is fixed.
// Long enough for Flynn's IAC-only TCPRcv after ActiveOpen; short enough that
// a client that never negotiates still sees the banner quickly.
export const TELNET_BANNER_HOLD_MS = 400;

/**
 * Wrap a raw TCP surface with telnet IAC filtering and send the greeting.
 * Shell-bound bytes are cleaned; NAWS updates session.resize.
 */
export function wrapTelnetSurface(raw: ByteSurface, session: ShellSession): ByteSurface {
  const listeners = {
    data: null as ((b: Uint8Array) => void) | null,
    close: null as (() => void) | null,
  };
  let closed = false;

  // Buffer ash output until the IAC greeting can stand alone on the wire.
  let hold = true;
  const pending: Uint8Array[] = [];
  let holdTimer: ReturnType<typeof setTimeout> | null = null;

  const writeShell = (bytes: Uint8Array) => {
    // NVT newlines then IAC-escape — order matters (CR is not 0xFF).
    raw.write(escapeIac(toNvtNewlines(bytes)));
  };

  const flushPending = () => {
    if (!hold) return;
    hold = false;
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    // One wire write for the whole held banner. Ash often emits `\n\n` then
    // the BusyBox line as separate PTY chunks; flushing them as two TCP
    // segments lets Flynn TCPRcv `\r\n\r\n` alone and leave the canvas blank.
    if (!closed && pending.length) {
      let total = 0;
      for (const c of pending) total += c.length;
      const all = new Uint8Array(total);
      let o = 0;
      for (const c of pending) {
        all.set(c, o);
        o += c.length;
      }
      writeShell(all);
    }
    pending.length = 0;
  };

  const parser = createTelnetParser({
    onData(bytes) {
      listeners.data?.(bytes);
    },
    onReply(bytes) {
      if (!closed) raw.write(bytes);
    },
    onNaws(cols, rows) {
      try {
        session.resize(cols, rows);
      } catch {
        /* */
      }
    },
  });

  raw.onData((chunk) => {
    // Client negotiation ⇒ Flynn already TCPRcv'd the IAC-only greeting.
    flushPending();
    parser.feed(chunk);
  });
  raw.onClose(() => {
    if (closed) return;
    closed = true;
    flushPending();
    listeners.close?.();
  });

  // Offer our options immediately (alone on the wire while `hold` is set).
  raw.write(telnetGreeting());
  holdTimer = setTimeout(flushPending, TELNET_BANNER_HOLD_MS);

  return {
    onData(cb) {
      listeners.data = cb;
    },
    onClose(cb) {
      listeners.close = cb;
    },
    write(bytes) {
      if (closed) return;
      if (hold) {
        pending.push(bytes);
        return;
      }
      writeShell(bytes);
    },
    close() {
      if (closed) return;
      closed = true;
      flushPending();
      raw.close();
    },
  };
}

/** Double every 0xFF so the client sees a literal IAC data byte. */
export function escapeIac(bytes: Uint8Array): Uint8Array {
  let extra = 0;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === IAC) extra++;
  if (!extra) return bytes;
  const out = new Uint8Array(bytes.length + extra);
  let j = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = checkedInvariant(bytes[i], "required bytes[i]");
    out[j++] = b;
    if (b === IAC) out[j++] = IAC;
  }
  return out;
}

/**
 * Telnet NVT line endings: bare LF → CRLF. Flynn (and classic Mac telnet
 * clients) treat LF as "down one row, same column" — a BusyBox ash banner
 * that uses Unix `\n` alone paints off the right edge (looks blank). Already
 * CRLF sequences are left alone; bare CR is unchanged.
 */
export function toNvtNewlines(bytes: Uint8Array): Uint8Array {
  let extra = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x0a && (i === 0 || bytes[i - 1] !== 0x0d)) extra++;
  }
  if (!extra) return bytes;
  const out = new Uint8Array(bytes.length + extra);
  let j = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = checkedInvariant(bytes[i], "required bytes[i]");
    if (b === 0x0a && (i === 0 || bytes[i - 1] !== 0x0d)) out[j++] = 0x0d;
    out[j++] = b;
  }
  return out;
}
