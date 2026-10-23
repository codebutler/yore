// Shared duplex shapes for the shell-server. Matches the Terminal session
// contract (`{ write, onData, resize, kill }`) and the vnet `connSurface`
// callback surface so bridges stay transport-agnostic.

/** A local ash (or future) shell session — byte duplex + winsize + teardown. */
export interface ShellSession {
  write(bytes: Uint8Array): void;
  onData(cb: (bytes: Uint8Array) => void): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

/** Peer / transport side — same shape as `connSurface()` from js/vnet/services. */
export interface ByteSurface {
  write(bytes: Uint8Array): void;
  onData(cb: (bytes: Uint8Array) => void): void;
  onClose(cb: () => void): void;
  close(): void;
}

export interface SessionInfo {
  id: string;
  transport: string;
  peer: string;
  /** The name the peer gave (a signed YoreNet offer's screen name), or "". */
  name: string;
  cols: number;
  rows: number;
  startedAt: number;
}
