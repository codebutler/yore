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
      const cols = ((sbBuf[0]! << 8) | sbBuf[1]!) >>> 0;
      const rows = ((sbBuf[2]! << 8) | sbBuf[3]!) >>> 0;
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
        const b = chunk[i]!;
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
 * Wrap a raw TCP surface with telnet IAC filtering and send the greeting.
 * Shell-bound bytes are cleaned; NAWS updates session.resize.
 */
export function wrapTelnetSurface(raw: ByteSurface, session: ShellSession): ByteSurface {
  const listeners = {
    data: null as ((b: Uint8Array) => void) | null,
    close: null as (() => void) | null,
  };
  let closed = false;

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

  raw.onData((chunk) => parser.feed(chunk));
  raw.onClose(() => {
    if (closed) return;
    closed = true;
    listeners.close?.();
  });

  // Offer our options immediately.
  raw.write(telnetGreeting());

  return {
    onData(cb) {
      listeners.data = cb;
    },
    onClose(cb) {
      listeners.close = cb;
    },
    write(bytes) {
      if (closed) return;
      // Escape IAC in shell output so clients don't mis-parse 0xFF.
      raw.write(escapeIac(bytes));
    },
    close() {
      if (closed) return;
      closed = true;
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
    const b = bytes[i]!;
    out[j++] = b;
    if (b === IAC) out[j++] = IAC;
  }
  return out;
}
