import { required as requireFixture } from "../../std/testing/required.ts";
import { bindWorkerHost } from "../worker-host.ts";
import { nativeWorkerHost } from "../native/worker-host.ts";
let releaseWorkers: (() => Promise<void>) | undefined;
beforeEach(() => {
  releaseWorkers = bindWorkerHost(nativeWorkerHost);
});
afterEach(async () => {
  await releaseWorkers?.();
});
import { afterEach, beforeEach, expect, test } from "bun:test";
import { acquireTerminalSession } from "./session.ts";
import { loadTerminalKeyEncoder } from "./key-encoder.ts";
import type { TerminalSurfaceEvents } from "./events.ts";
const colors = { foreground: 0, background: 0xffffff, cursor: 0, palette: [] };
const until = async (ready: () => boolean) => {
  const end = Date.now() + 5000;
  while (!ready()) {
    if (Date.now() > end) throw new Error("worker timeout");
    await new Promise((r) => setTimeout(r, 5));
  }
};
function events(data: string[]): TerminalSurfaceEvents {
  const noop = () => {};
  return {
    onReady: noop,
    onResize: noop,
    onError: (message) => {
      throw Error(message);
    },
    onData: (bytes) => data.push(new TextDecoder().decode(bytes)),
    onBell: noop,
    onTitle: noop,
    onCwd: noop,
    onClipboard: noop,
    onNotification: noop,
    onLink: noop,
    onMarks: noop,
    onViewport: noop,
    onSearch: noop,
    onKey: () => true,
  };
}
test("renderer adoption retains the VT and retires only the final subscription", async () => {
  const id = Symbol(),
    first: string[] = [],
    second: string[] = [];
  const a = acquireTerminalSession(id, { mode: "interactive" }, events(first), () => {}, colors);
  let b: ReturnType<typeof acquireTerminalSession> | undefined;
  try {
    await until(() => !!a.session.grid);
    a.session.send({ type: "write", bytes: new TextEncoder().encode("retained") });
    await until(() => a.session.grid?.lines[0][0].text === "r");
    a.release();
    b = acquireTerminalSession(id, { mode: "interactive" }, events(second), () => {}, colors);
    expect(b.session).toBe(a.session);
    await Promise.resolve();
    expect(
      b.session.grid?.lines[0]
        .slice(0, 8)
        .map((c) => c.text)
        .join(""),
    ).toBe("retained");
    // A pending mode change must prevent encoding against the old mode snapshot.
    b.session.send({ type: "write", bytes: new TextEncoder().encode("\x1b[?1h") });
    b.session.send({
      type: "key",
      key: {
        kind: "down",
        key: "ArrowUp",
        code: "ArrowUp",
        keyCode: 38,
        location: 0,
        repeat: false,
        shift: false,
        alt: false,
        ctrl: false,
        meta: false,
        inText: true,
        composing: false,
      },
    });
    await until(() => second.length > 0);
    expect(first).toEqual([]);
    expect(second).toEqual(["\x1bOA"]);
  } finally {
    a.release();
    b?.release();
    await Promise.resolve();
  }
  expect(a.session.grid).toBeNull();
});

test("host shutdown retires the terminal worker and reports its loss once", async () => {
  const failures: string[] = [];
  const callbacks = events([]);
  callbacks.onError = (message: string) => failures.push(message);
  const lease = acquireTerminalSession(
    Symbol(),
    { mode: "interactive" },
    callbacks,
    () => {},
    colors,
  );
  try {
    await until(() => !!lease.session.grid);
    await requireFixture(releaseWorkers, "session.test.ts:106: expected releaseWorkers")();
    lease.session.send({ type: "write", bytes: new TextEncoder().encode("too late") });
    expect(failures).toEqual(["Terminal worker stopped"]);
  } finally {
    lease.release();
    await Promise.resolve();
  }
  expect(lease.session.grid).toBeNull();
});

test("local key encoding cannot overtake queued committed text or paste", async () => {
  const encoder = await loadTerminalKeyEncoder();
  encoder.dispose();
  const data: string[] = [];
  const lease = acquireTerminalSession(
    Symbol(),
    { mode: "interactive" },
    events(data),
    () => {},
    colors,
  );
  const enter = {
    kind: "down",
    key: "Enter",
    code: "Enter",
    keyCode: 13,
    location: 0,
    repeat: false,
    shift: false,
    alt: false,
    ctrl: false,
    meta: false,
    inText: true,
    composing: false,
  } as const;
  try {
    await until(() => !!lease.session.grid);
    // Prove the fast path is active before exercising its ordering barrier.
    lease.session.send({ type: "key", key: enter });
    expect(data).toEqual(["\r"]);
    data.length = 0;
    lease.session.send({ type: "text", text: "committed", paste: false });
    lease.session.send({ type: "key", key: enter });
    lease.session.send({ type: "text", text: "pasted", paste: true });
    lease.session.send({ type: "key", key: enter });
    await until(() => data.length === 4);
    expect(data).toEqual(["committed", "\r", "pasted", "\r"]);
    // A nonpainting operation must acknowledge completion too, or the fast
    // path would stay disabled indefinitely in a terminal with echo disabled.
    lease.session.send({ type: "focus", focused: true });
    await new Promise<void>((resolve) => {
      const processed = (message: MessageEvent<unknown>) => {
        const event = message.data;
        if (
          event === null ||
          typeof event !== "object" ||
          !("type" in event) ||
          event.type !== "processed"
        ) {
          return;
        }
        lease.session.worker.removeEventListener("message", processed);
        resolve();
      };
      lease.session.worker.addEventListener("message", processed);
    });
    data.length = 0;
    lease.session.send({ type: "key", key: enter });
    expect(data).toEqual(["\r"]);
  } finally {
    lease.release();
    await Promise.resolve();
  }
});
