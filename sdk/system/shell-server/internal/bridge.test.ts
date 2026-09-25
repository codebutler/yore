import { expect, test } from "bun:test";
import { bridgeSession } from "./bridge.ts";
import type { ByteSurface, ShellSession } from "./types.ts";

function fakeSurface(): ByteSurface & {
  _data: Uint8Array[];
  _closed: boolean;
  _push(b: Uint8Array): void;
  _hangup(): void;
} {
  let onData: ((b: Uint8Array) => void) | null = null;
  let onClose: (() => void) | null = null;
  const self = {
    _data: [] as Uint8Array[],
    _closed: false,
    onData(cb: (b: Uint8Array) => void) {
      onData = cb;
    },
    onClose(cb: () => void) {
      onClose = cb;
    },
    write(bytes: Uint8Array) {
      self._data.push(bytes);
    },
    close() {
      if (self._closed) return;
      self._closed = true;
      onClose?.();
    },
    _push(b: Uint8Array) {
      onData?.(b);
    },
    _hangup() {
      onClose?.();
    },
  };
  return self;
}

function fakeSession(): ShellSession & {
  _writes: Uint8Array[];
  _killed: boolean;
  _emit(b: Uint8Array): void;
  _resize: { cols: number; rows: number } | null;
} {
  let onData: ((b: Uint8Array) => void) | null = null;
  const self = {
    _writes: [] as Uint8Array[],
    _killed: false,
    _resize: null as { cols: number; rows: number } | null,
    write(bytes: Uint8Array) {
      self._writes.push(bytes);
    },
    onData(cb: (b: Uint8Array) => void) {
      onData = cb;
    },
    resize(cols: number, rows: number) {
      self._resize = { cols, rows };
    },
    kill() {
      self._killed = true;
    },
    _emit(b: Uint8Array) {
      onData?.(b);
    },
  };
  return self;
}

test("bridgeSession forwards peer → session and session → peer", () => {
  const session = fakeSession();
  const surface = fakeSurface();
  bridgeSession(session, surface);

  surface._push(new Uint8Array([1, 2, 3]));
  expect(session._writes).toEqual([new Uint8Array([1, 2, 3])]);

  session._emit(new Uint8Array([9, 8]));
  expect(surface._data).toEqual([new Uint8Array([9, 8])]);
});

test("bridgeSession peer hangup kills the session", () => {
  const session = fakeSession();
  const surface = fakeSurface();
  bridgeSession(session, surface);
  surface._hangup();
  expect(session._killed).toBe(true);
});

test("bridgeSession.close is idempotent and tears down both sides", () => {
  const session = fakeSession();
  const surface = fakeSurface();
  const h = bridgeSession(session, surface);
  h.close();
  h.close();
  expect(session._killed).toBe(true);
  expect(surface._closed).toBe(true);
});
