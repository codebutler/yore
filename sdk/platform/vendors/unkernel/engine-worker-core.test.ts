import { expect, mock, test } from "bun:test";
import { createEngineWorker } from "./engine-worker-core.ts";
import { buildCmdline, type FromWorker, type WorkerRequest } from "./protocol.ts";
import type { KernelInstance, Pty, PtyEnd } from "../../../../vendor/unkernel/dist/web.mjs";

function makeBootRequest(overrides: Partial<Extract<WorkerRequest, { t: "boot" }>> = {}) {
  return {
    t: "boot" as const,
    imageUrl: "https://example.org/debian.erofs",
    imageBytes: 1024,
    imageSha256: "a".repeat(64),
    imageCache: "linux-debian-1",
    dataDisk: { name: "linux-debian", backend: "opfs" as const },
    cmdline: buildCmdline({ user: "alice", host: "yore" }),
    memoryMiB: 512,
    debug: false,
    net: new MessageChannel().port1,
    vsock: new MessageChannel().port1,
    wayland: new MessageChannel().port1,
    sound: new MessageChannel().port1,
    files: new MessageChannel().port1,
    gpu: new MessageChannel().port1,
    ...overrides,
  };
}

function makeFakePty() {
  const { promise: ended, resolve: finish } = Promise.withResolvers<PtyEnd>();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const close = mock(() => Promise.resolve());
  const kill = mock(() => {});
  const write = mock(() => Promise.resolve());
  const resize = mock(() => {});
  const pty = {
    output: new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    }),
    ended,
    close,
    kill,
    write,
    resize,
  } as unknown as Pty;
  return {
    pty,
    close,
    kill,
    write,
    resize,
    push(bytes: Uint8Array) {
      controller.enqueue(bytes);
    },
    exit(end: PtyEnd) {
      finish(end);
      controller.close();
    },
  };
}

function makeFakeVm(opts: { spawn?: KernelInstance["spawn"] } = {}) {
  const stop = mock(() => Promise.resolve());
  const sync = mock(() => Promise.resolve(true));
  const exec = mock(() => Promise.resolve({ exitCode: 0, stdout: "", stderr: "" }));
  const mount = mock(() => Promise.resolve());
  const spawn = mock(
    opts.spawn ??
      (() => {
        const p = makeFakePty();
        return Promise.resolve(p.pty);
      }),
  );
  const vm = {
    vsock: {},
    kernel: { block: { disks: [{ persistent: false }, { persistent: true }] } },
    exec,
    mount,
    stop,
    sync,
    spawn,
  } as unknown as KernelInstance;
  return { vm, stop, sync, exec, mount, spawn };
}

test("boot offline with missing image piece reports image-unavailable error code", async () => {
  const sent: FromWorker[] = [];
  let triggerFetchError!: (err: unknown, start: number) => void;
  const dispatch = createEngineWorker({
    send(m) {
      sent.push(m);
    },
    checkSupport: () => Promise.resolve({ jspi: true } as never),
    openImageCache: (_url, _size, _name, options) => {
      triggerFetchError = options?.onFetchError ?? (() => {});
      return Promise.resolve({
        prefetch: () => Promise.resolve(),
        fetch: () => Promise.reject(new Error("offline")),
      });
    },
    setGlobalFetch: () => {},
    createKernel: () => {
      triggerFetchError(new TypeError("Failed to fetch"), 0);
      return Promise.reject(new Error("EIO reading rootfs"));
    },
  });
  await dispatch(makeBootRequest());
  const err = sent.find((m) => m.t === "error");
  expect(err).toMatchObject({
    t: "error",
    op: "boot",
    code: "image-unavailable",
  });
});

test("mid-session image piece fetch error emits throttled image-fetch-error", async () => {
  const sent: FromWorker[] = [];
  let clock = 1000;
  let triggerFetchError!: (err: unknown, start: number) => void;
  const { vm } = makeFakeVm();
  const dispatch = createEngineWorker({
    send(m) {
      sent.push(m);
    },
    now: () => clock,
    imageErrorThrottleMs: 1000,
    checkSupport: () => Promise.resolve({ jspi: true } as never),
    openImageCache: (_url, _size, _name, options) => {
      triggerFetchError = options?.onFetchError ?? (() => {});
      return Promise.resolve({
        prefetch: () => Promise.resolve(),
        fetch: () => Promise.resolve(new Response()),
      });
    },
    setGlobalFetch: () => {},
    createKernel: () => Promise.resolve(vm),
    attachWland: () => Promise.resolve(() => {}),
    bridgeVsock: () => () => {},
    portFs: () => ({}) as never,
    soundSinkOverPort: () => ({}) as never,
  });
  await dispatch(makeBootRequest());
  triggerFetchError(new Error("network down"), 0);
  triggerFetchError(new Error("network down again"), 1024);
  clock += 1500;
  triggerFetchError(new Error("still down"), 2048);
  const fetchErrors = sent.filter((m) => m.t === "image-fetch-error");
  expect(fetchErrors).toHaveLength(2);
  expect(fetchErrors[0]?.message).toContain("network down");
  expect(fetchErrors[1]?.message).toContain("still down");
});

test("pty-exit deletes bookkeeping before notifying, pty-kill closes immediately, and stopped worker ignores late pty control messages", async () => {
  const sent: FromWorker[] = [];
  const pty1 = makeFakePty();
  const pty2 = makeFakePty();
  const pty3 = makeFakePty();
  let spawnIndex = 0;
  const { vm } = makeFakeVm({
    spawn: () => {
      const next = [pty1, pty2, pty3][spawnIndex++];
      if (!next) throw new Error("unexpected spawn");
      return Promise.resolve(next.pty);
    },
  });
  const dispatch = createEngineWorker({
    send(m) {
      sent.push(m);
      // Immediately reopen the same id when pty-exit is delivered:
      // must succeed because ptys.delete(id) ran before send().
      if (m.t === "pty-exit" && m.id === 1 && spawnIndex === 1) {
        void dispatch({ t: "pty-open", id: 1, cols: 80, rows: 24, user: "alice" });
      }
    },
    checkSupport: () => Promise.resolve({ jspi: true } as never),
    openImageCache: () =>
      Promise.resolve({
        prefetch: () => Promise.resolve(),
        fetch: () => Promise.resolve(new Response()),
      }),
    setGlobalFetch: () => {},
    createKernel: () => Promise.resolve(vm),
    attachWland: () => Promise.resolve(() => {}),
    bridgeVsock: () => () => {},
    portFs: () => ({}) as never,
    soundSinkOverPort: () => ({}) as never,
  });
  await dispatch(makeBootRequest());
  await dispatch({ t: "pty-open", id: 1, cols: 80, rows: 24, user: "alice" });
  pty1.exit({ type: "exit", code: 0 });
  await Bun.sleep(10);
  // Reopened pty 1 succeeded (no code:-1 duplicate open error)
  expect(sent.filter((m) => m.t === "pty-exit")).toEqual([{ t: "pty-exit", id: 1, code: 0 }]);
  expect(spawnIndex).toBe(2);

  // Killing pty 1 removes it immediately so a later exit emits no extra pty-exit
  await dispatch({ t: "pty-kill", id: 1 });
  expect(pty2.kill).toHaveBeenCalledTimes(1);
  expect(pty2.close).toHaveBeenCalledTimes(1);
  pty2.exit({ type: "signal", signal: 9 });
  await Bun.sleep(10);
  expect(sent.filter((m) => m.t === "pty-exit")).toHaveLength(1);

  // Open pty 2 and shut down: shutdown closes active PTYs
  await dispatch({ t: "pty-open", id: 2, cols: 80, rows: 24, user: "alice" });
  await dispatch({ t: "shutdown" });
  expect(pty3.close).toHaveBeenCalledTimes(1);

  // Late pty-input/resize/kill after shutdown are ignored silently
  const before = sent.length;
  await dispatch({ t: "pty-input", id: 2, bytes: new Uint8Array([1]) });
  await dispatch({ t: "pty-resize", id: 2, cols: 40, rows: 10 });
  await dispatch({ t: "pty-kill", id: 2 });
  expect(sent.length).toBe(before);
});

test("opt-in ninepRoot mounts dual worker-to-worker MessagePort 9P filesystems and closes them on shutdown", async () => {
  const sent: FromWorker[] = [];
  const { vm, mount } = makeFakeVm();
  const rootClose = mock(() => Promise.resolve());
  const nixClose = mock(() => Promise.resolve());
  const createdPorts: Array<{ cacheMode?: string; readOnly?: boolean }> = [];
  const rootChannel = new MessageChannel();
  const nixChannel = new MessageChannel();

  const dispatch = createEngineWorker({
    send(m) {
      sent.push(m);
    },
    checkSupport: () => Promise.resolve({ jspi: true } as never),
    openImageCache: () =>
      Promise.resolve({
        prefetch: () => Promise.resolve(),
        fetch: () => Promise.resolve(new Response()),
      }),
    setGlobalFetch: () => {},
    createKernel: () => Promise.resolve(vm),
    attachWland: () => Promise.resolve(() => {}),
    bridgeVsock: () => () => {},
    portFs: () => ({}) as never,
    createNinePPortFs: ((_port: MessagePort, opts?: { cacheMode?: string; readOnly?: boolean }) => {
      createdPorts.push({ cacheMode: opts?.cacheMode, readOnly: opts?.readOnly });
      const close = opts?.cacheMode === "loose" ? nixClose : rootClose;
      return { close } as never;
    }) as never,
    soundSinkOverPort: () => ({}) as never,
  });

  await dispatch(
    makeBootRequest({
      ninepRoot: {
        enabled: true,
        arch: "aarch64-linux",
        nixStoreAname: "/nix/store/aarch64-linux",
        rootPort: rootChannel.port1,
        nixStorePort: nixChannel.port1,
      },
    }),
  );

  expect(sent.some((m) => m.t === "booted")).toBe(true);
  expect(createdPorts).toEqual([
    { cacheMode: "none", readOnly: false },
    { cacheMode: "loose", readOnly: true },
  ]);
  // /mnt/yore + /mnt/linux-root + /nix/store (ro)
  expect(mount).toHaveBeenCalledTimes(3);
  expect(mount.mock.calls[1]?.[0]).toBe("/mnt/linux-root");
  expect(mount.mock.calls[2]?.[0]).toBe("/nix/store");
  expect(mount.mock.calls[2]?.[2]).toEqual({ readOnly: true });

  await dispatch({ t: "shutdown" });
  expect(rootClose).toHaveBeenCalledTimes(1);
  expect(nixClose).toHaveBeenCalledTimes(1);
  rootChannel.port2.close();
  nixChannel.port2.close();
});
