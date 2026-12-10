import { expect, mock, test } from "bun:test";
import { spawnDetachedApp, watchDetachedApp } from "./detached-app.ts";
import type { PtyEnd } from "../../../../vendor/unkernel/dist/web.mjs";

function fixture() {
  const { promise: ended, resolve: finish } = Promise.withResolvers<PtyEnd>();
  const closeStdin = mock(() => {});
  const cancelStdout = mock(() => {});
  let stderr!: ReadableStreamDefaultController<Uint8Array>;
  const proc = {
    stdin: new WritableStream<Uint8Array | string>({ close: closeStdin }),
    stdout: new ReadableStream<Uint8Array>({ cancel: cancelStdout }),
    stderr: new ReadableStream<Uint8Array>({
      start(controller) {
        stderr = controller;
      },
    }),
    ended,
  };
  const encoder = new TextEncoder();
  return {
    proc,
    closeStdin,
    cancelStdout,
    write(text: string) {
      stderr.enqueue(encoder.encode(text));
    },
    desiredStderrSize() {
      return stderr.desiredSize;
    },
    exit(end: PtyEnd) {
      finish(end);
      stderr.close();
    },
  };
}

test("detached apps use sh -lc as the boot user with the exact command", async () => {
  const { proc } = fixture();
  const spawn = mock(() => Promise.resolve(proc));
  const cmd = 'mousepad "/home/spike/notes and ideas.txt"';
  expect(await spawnDetachedApp({ spawn }, cmd, "spike")).toBe(proc);
  expect(spawn).toHaveBeenCalledWith("sh", ["-lc", cmd], { pty: false, user: "spike" });
});

test("early nonzero exit reports the last 1 KiB of stderr", async () => {
  const f = fixture();
  const send = mock(() => {});
  const watched = watchDetachedApp(f.proc, "missing-app", send);
  f.write("a".repeat(2048));
  f.write("b".repeat(1020));
  f.write("é!\n");
  f.exit({ type: "exit", code: 127 });
  await watched;
  expect(f.closeStdin).toHaveBeenCalledTimes(1);
  expect(f.cancelStdout).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith({
    t: "exec-exit",
    cmd: "missing-app",
    code: 127,
    stderrTail: "b".repeat(1020) + "é!\n",
  });
});

test("early crashes surface as a shell-style exit status", async () => {
  const f = fixture();
  const send = mock(() => {});
  const watched = watchDetachedApp(f.proc, "crashing-app", send);
  f.exit({ type: "signal", signal: 11, coreDumped: true });
  await watched;
  expect(send).toHaveBeenCalledWith({
    t: "exec-exit",
    cmd: "crashing-app",
    code: 139,
    stderrTail: "",
  });
});

test("a successful exit produces no failure message", async () => {
  const f = fixture();
  const send = mock(() => {});
  const watched = watchDetachedApp(f.proc, "app", send);
  f.exit({ type: "exit", code: 0 });
  await watched;
  expect(send).not.toHaveBeenCalled();
});

test("stderr keeps draining after the startup window and late exits stay silent", async () => {
  const f = fixture();
  const send = mock(() => {});
  const watched = watchDetachedApp(f.proc, "app", send, 0);
  await Bun.sleep(5);
  f.write("late stderr");
  await Bun.sleep(0);
  expect(f.desiredStderrSize()).toBe(1);
  f.exit({ type: "exit", code: 2 });
  await watched;
  expect(send).not.toHaveBeenCalled();
});

test("fast-exiting missing program still reports exit status when stream teardown rejects", async () => {
  const { promise: ended, resolve: finish } = Promise.withResolvers<PtyEnd>();
  const encoder = new TextEncoder();
  const proc = {
    stdin: new WritableStream<Uint8Array | string>({
      close() {
        return Promise.reject(new Error("broken pipe"));
      },
    }),
    stdout: new ReadableStream<Uint8Array>({
      cancel() {
        return Promise.reject(new Error("stream closed"));
      },
    }),
    stderr: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("sh: 1: no-such-app: not found\n"));
        controller.close();
      },
    }),
    ended,
  };
  const send = mock(() => {});
  const watched = watchDetachedApp(proc, "no-such-app", send);
  finish({ type: "exit", code: 127 });
  await watched;
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith({
    t: "exec-exit",
    cmd: "no-such-app",
    code: 127,
    stderrTail: "sh: 1: no-such-app: not found\n",
  });
});
