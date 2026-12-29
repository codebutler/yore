import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test, afterEach } from "bun:test";
import {
  acceptConnection,
  kickAll,
  kickSession,
  listSessions,
  sessionCount,
  setSessionFactoryForTests,
} from "./sessions.ts";
import type { ByteSurface, ShellSession } from "./types.ts";

function fakeSurface(): ByteSurface & { _hangup(): void; _push(b: Uint8Array): void } {
  let onData: ((b: Uint8Array) => void) | null = null;
  let onClose: (() => void) | null = null;
  let closed = false;
  return {
    onData(cb) {
      onData = cb;
    },
    onClose(cb) {
      onClose = cb;
    },
    write() {},
    close() {
      if (closed) return;
      closed = true;
      onClose?.();
    },
    _hangup() {
      onClose?.();
    },
    _push(b) {
      onData?.(b);
    },
  };
}

afterEach(() => {
  kickAll();
  setSessionFactoryForTests(null);
});

test("acceptConnection tracks and kicks sessions", async () => {
  const killed: string[] = [];
  setSessionFactoryForTests(() => {
    return fixturePromise(() => {
      const id = `s-${String(killed.length)}`;
      return {
        write() {},
        onData() {},
        resize() {},
        kill() {
          killed.push(id);
        },
      } satisfies ShellSession;
    });
  });

  const a = fakeSurface();
  const id = await acceptConnection({
    surface: a,
    transport: "telnet",
    peer: "test",
  });
  expect(sessionCount()).toBe(1);
  expect(listSessions()[0].id).toBe(id);
  expect(listSessions()[0].transport).toBe("telnet");

  expect(kickSession(id)).toBe(true);
  expect(sessionCount()).toBe(0);
  expect(killed.length).toBe(1);
});

test("peer hangup removes the session from the table", async () => {
  setSessionFactoryForTests(() =>
    fixturePromise(() => ({
      write() {},
      onData() {},
      resize() {},
      kill() {},
    })),
  );
  const a = fakeSurface();
  await acceptConnection({ surface: a, transport: "telnet" });
  expect(sessionCount()).toBe(1);
  a._hangup();
  expect(sessionCount()).toBe(0);
});

test("a session whose other side went while it was opened is ended, not listed", async () => {
  let killed = 0;
  setSessionFactoryForTests(() =>
    fixturePromise(() => ({ write() {}, onData() {}, resize() {}, kill: () => killed++ })),
  );
  const gone: ByteSurface = {
    ...fakeSurface(),
    onClose(cb) {
      cb();
    },
  };
  await acceptConnection({ surface: gone, transport: "p2p" });
  expect(killed).toBe(1);
  expect(sessionCount()).toBe(0);
});
