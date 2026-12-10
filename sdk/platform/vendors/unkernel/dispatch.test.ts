import { ImageUnavailableError, UnsupportedJspiError } from "./protocol.ts";
import { expect, test } from "bun:test";
import { createDispatcher, failureMessage } from "./dispatch.ts";
import type { FromWorker, WorkerRequest } from "./protocol.ts";

const open = (id: number): WorkerRequest => ({
  t: "pty-open",
  id,
  cols: 80,
  rows: 24,
  user: "user",
});
const input = (id: number): WorkerRequest => ({ t: "pty-input", id, bytes: new Uint8Array([65]) });

test("each terminal waits for its own open and input while other terminals keep accepting keys", async () => {
  let finishSync!: () => void;
  let finishWrite!: () => void;
  const sync = new Promise<void>((r) => {
    finishSync = r;
  });
  const write = new Promise<void>((r) => {
    finishWrite = r;
  });
  const seen: string[] = [];
  const dispatch = createDispatcher(
    async (m) => {
      seen.push("id" in m ? `${m.t}${String(m.id)}` : m.t);
      if (m.t === "sync") await sync;
      if (m.t === "pty-input" && m.id === 1) await write;
    },
    () => {
      throw new Error("unexpected failure");
    },
  );
  await dispatch(open(1));
  await dispatch(open(2));
  const syncing = dispatch({ t: "sync" });
  const opening = dispatch(open(3));
  const early = dispatch(input(3));
  const writing = dispatch(input(1));
  const resizing = dispatch({ t: "pty-resize", id: 1, cols: 50, rows: 10 });
  await dispatch(input(2));
  expect(seen).toEqual(["pty-open1", "pty-open2", "sync", "pty-input1", "pty-input2"]);
  finishSync();
  await Promise.all([syncing, opening, early]);
  finishWrite();
  await Promise.all([writing, resizing]);
  expect(seen.slice(-3)).toEqual(["pty-open3", "pty-input3", "pty-resize1"]);
});

test("failed open identifies the terminal and subsequent messages can run", async () => {
  const failures: FromWorker[] = [];
  const dispatch = createDispatcher(
    (m) => (m.t === "pty-open" ? Promise.reject(new Error("unknown user")) : Promise.resolve()),
    (m, err) => {
      failures.push(failureMessage(m, err));
    },
  );
  await dispatch(open(9));
  await dispatch({ t: "sync" });
  expect(failures).toEqual([{ t: "pty-exit", id: 9, code: -1 }]);
});

test("control failures report the operation that the caller is waiting for", async () => {
  const failures: FromWorker[] = [];
  const dispatch = createDispatcher(
    () => Promise.reject(new Error("guest unavailable")),
    (m, err) => {
      failures.push(failureMessage(m, err));
    },
  );
  await dispatch({ t: "sync" });
  await dispatch({ t: "exec-detached", cmd: "true" });
  expect(failures).toEqual([
    { t: "error", op: "sync", message: "guest unavailable" },
    { t: "error", op: "exec-detached", message: "guest unavailable" },
  ]);
});

test("JSPI preflight failure carries the typed error code over the worker boundary", () => {
  expect(failureMessage({ t: "check-support" }, new UnsupportedJspiError())).toMatchObject({
    t: "error",
    op: "check-support",
    code: "unsupported-jspi",
  });
});

test("ImageUnavailableError carries the image-unavailable code over the worker boundary", () => {
  const ports = {
    net: new MessageChannel().port1,
    vsock: new MessageChannel().port1,
    wayland: new MessageChannel().port1,
    sound: new MessageChannel().port1,
    files: new MessageChannel().port1,
    gpu: new MessageChannel().port1,
  };
  expect(
    failureMessage(
      {
        t: "boot",
        imageUrl: "https://example.org/d",
        imageBytes: 512,
        imageSha256: "a".repeat(64),
        dataDisk: { name: "linux-debian", backend: "opfs" },
        cmdline: "",
        memoryMiB: 512,
        debug: false,
        ...ports,
      },
      new ImageUnavailableError("offline"),
    ),
  ).toMatchObject({
    t: "error",
    op: "boot",
    code: "image-unavailable",
    message: "offline",
  });
});
