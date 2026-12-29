// Bridge a ShellSession to a ByteSurface: peer bytes → session.write,
// session.onData → peer.write, peer close → session.kill (+ optional
// session-death → peer.close). Pure (no VFS/DOM) — bun-testable with fakes.

import type { ByteSurface, ShellSession } from "./types.ts";

export interface BridgeHandle {
  /** Tear down both sides (idempotent). */
  close(): void;
}

/**
 * Wire a local shell session to a remote/peer byte surface.
 * @param session local ash (etc.) duplex
 * @param surface peer transport (vnet connSurface, P2P stream, …)
 * @param opts.onResize optional — when the transport learns a winsize
 *   out-of-band it can call session.resize itself; this hook is unused
 *   by the plain bridge (telnet NAWS calls resize directly).
 */
export function bridgeSession(
  session: ShellSession,
  surface: ByteSurface,
  opts: { onClose?: () => void } = {},
): BridgeHandle {
  let closed = false;
  const finish = () => {
    if (closed) return;
    closed = true;
    try {
      session.kill();
    } catch {
      /* */
    }
    try {
      surface.close();
    } catch {
      /* */
    }
    opts.onClose?.();
  };

  surface.onData((bytes) => {
    if (closed) return;
    try {
      session.write(bytes);
    } catch {
      finish();
    }
  });
  session.onData((bytes) => {
    if (closed) return undefined;
    try {
      return surface.write(bytes);
    } catch {
      finish();
      return undefined;
    }
  });
  session.onExit?.(finish);
  surface.onClose(() => {
    finish();
  });

  return { close: finish };
}
