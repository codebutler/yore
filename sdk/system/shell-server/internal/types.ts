// Shared duplex shapes for the shell-server. Matches the Terminal session
// contract (`{ write, onData, resize, kill }`) and the vnet `connSurface`
// callback surface so bridges stay transport-agnostic.

/** A local ash (or future) shell session — byte duplex + winsize + teardown. */
export interface ShellSession {
  write(bytes: Uint8Array): void;
  /** A promise `cb` answers with settles once the bytes are on their way: a
   *  shell that writes faster than that may wait for it. */
  onData(cb: (bytes: Uint8Array) => unknown): void;
  /** The shell ended by itself. (Yore's own never does.) */
  onExit?(cb: () => void): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

/** Peer / transport side — same shape as `connSurface()` from js/vnet/services. */
export interface ByteSurface {
  /** May answer with a promise that settles once the bytes are on their way. */
  write(bytes: Uint8Array): unknown;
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
