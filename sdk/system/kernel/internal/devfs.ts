// devfs — the kernel's tiny device filesystem (§8.2 / §10.5 of
// docs/terminal.md). Special fds, NOT VFS records, so `2>/dev/null`,
// `cat /dev/zero`, and friends work without touching the real filesystem.
// Each device is a lightweight object satisfying the Stream consumer surface
// (read / onData / write / end / async-iterate / closed) so the executor can
// drop it into a command's fd table or a redirection exactly like a pipe.
//
// Pure, browser-free — `bun test`-friendly.
//
// v1 implements the always-available, context-free devices: null, zero, full.
// /dev/stdin|stdout|stderr|tty are *contextual* (they alias the current
// process's fds), so the shell executor maps those at redirection time rather
// than here.

const DEV_CHUNK = 64 * 1024;
const unsub = () => {};

/** /dev/null — reads hit EOF immediately; writes are discarded. */
export function nullDevice() {
  let closed = false;
  return {
    get closed() {
      return closed;
    },
    write: () => Promise.resolve(),
    end: () => {
      closed = true;
    },
    read: () => Promise.resolve(null),
    readAll: () => Promise.resolve(new Uint8Array(0)),
    onData: () => unsub,
    onEnd: (cb: () => void) => {
      cb();
      return unsub;
    },
    [Symbol.asyncIterator]() {
      return { next: async () => ({ value: undefined, done: true }) };
    },
  };
}

/** /dev/zero — an endless source of NUL bytes; writes are discarded. */
export function zeroDevice(chunkSize = DEV_CHUNK) {
  let closed = false;
  const dev = {
    get closed() {
      return closed;
    },
    write: () => Promise.resolve(),
    end: () => {
      closed = true;
    },
    read: () => Promise.resolve(closed ? null : new Uint8Array(chunkSize)),
    // Deliberately not provided as a finite drain — /dev/zero never ends.
    readAll: () => Promise.reject(new Error("cannot drain /dev/zero (infinite)")),
    onData: () => unsub,
    onEnd: (cb: () => void) => {
      if (closed) cb();
      return unsub;
    },
    [Symbol.asyncIterator]() {
      return {
        next: async () => {
          const v = await dev.read();
          return v === null ? { value: undefined, done: true } : { value: v, done: false };
        },
      };
    },
  };
  return dev;
}

/** /dev/full — reads NUL bytes like /dev/zero; every write fails ENOSPC. */
export function fullDevice(chunkSize = DEV_CHUNK) {
  const dev = zeroDevice(chunkSize);
  dev.write = () => Promise.reject(new Error("ENOSPC: no space left on device"));
  return dev;
}

/** True for `/dev` and any `/dev/<name>` path. */
export function isDevPath(path: string) {
  return typeof path === "string" && (path === "/dev" || path.startsWith("/dev/"));
}

/** The device name from a /dev/<name> path. */
export function devName(path: string) {
  return String(path).replace(/^\/dev\//, "");
}

/**
 * Open a context-free device by bare name (no leading /dev/). Throws for an
 * unknown device. Contextual devices (stdin/stdout/stderr/tty) are not here.
 * @param {string} name
 */
export function openDev(name: string) {
  switch (name) {
    case "null":
      return nullDevice();
    case "zero":
      return zeroDevice();
    case "full":
      return fullDevice();
    default:
      throw new Error(`no such device: /dev/${name}`);
  }
}
