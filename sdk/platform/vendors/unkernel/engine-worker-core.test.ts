import { expect, mock, test } from "bun:test";
import { createEngineWorker } from "./engine-worker-core.ts";
import { buildCmdline, type FromWorker, type WorkerRequest } from "./protocol.ts";
import {
  P9,
  P9_DOTL_VERSION,
  P9_ERRNO,
  P9_NOFID,
  decodeP9,
  encodeP9,
} from "../../ninep-protocol.ts";
import type { NinePRootPortReply, NinePRootPortRequest } from "../../ninep-port-protocol.ts";
import {
  P9_PORT,
  p9PortHandler,
  serve9p,
  type CreateKernelOptions,
  type KernelInstance,
  type P9MessagePortLike,
  type P9MessagePortOptions,
  type P9RawHandler,
  type Pty,
  type PtyEnd,
  type Vsock,
  type VsockConnection,
} from "../../../../vendor/unkernel/dist/web.mjs";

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

function makeFakeVm(
  opts: { spawn?: KernelInstance["spawn"]; disks?: Array<{ persistent: boolean }> } = {},
) {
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
    kernel: { block: { disks: opts.disks ?? [{ persistent: false }, { persistent: true }] } },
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

test("legacy boot (ninepRoot omitted) attaches dataDisk without root9p or p9Exports", async () => {
  const sent: FromWorker[] = [];
  const { vm, mount } = makeFakeVm();
  let kernelOpts: CreateKernelOptions | undefined;
  const p9HandlerMock = mock(() => ({ handle: () => new Uint8Array() }) as P9RawHandler);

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
    p9PortHandler: p9HandlerMock,
    createKernel: (opts) => {
      kernelOpts = opts;
      return Promise.resolve(vm);
    },
    attachWland: () => Promise.resolve(() => {}),
    bridgeVsock: () => () => {},
    portFs: () => ({}) as never,
    soundSinkOverPort: () => ({}) as never,
  });

  await dispatch(makeBootRequest());
  expect(sent.some((m) => m.t === "booted")).toBe(true);
  expect(p9HandlerMock).not.toHaveBeenCalled();
  expect(kernelOpts?.root9p).toBeUndefined();
  expect(kernelOpts?.p9Exports).toBeUndefined();
  expect(kernelOpts?.disks).toEqual([
    { kind: "data", backend: "idb", name: "linux-debian", template: "bundled" },
  ]);
  expect(mount).toHaveBeenCalledTimes(1);
  expect(mount.mock.calls[0]?.[0]).toBe("/mnt/yore");

  await dispatch({ t: "shutdown" });
});

test("opt-in ninepRoot wires raw p9PortHandler root9p + p9Exports before createKernel and closes on shutdown", async () => {
  const sent: FromWorker[] = [];
  // No persistent changes disk in 9P-root mode: only the read-only seeding distro disk.
  const { vm, mount } = makeFakeVm({ disks: [{ persistent: false }] });
  const rootClose = mock(() => {});
  const nixClose = mock(() => {});
  const order: string[] = [];
  const handlerCalls: Array<{ port: P9MessagePortLike; opts?: P9MessagePortOptions }> = [];
  let kernelOpts: CreateKernelOptions | undefined;
  const rootChannel = new MessageChannel();
  const nixChannel = new MessageChannel();

  const rootHandler: P9RawHandler = {
    attachAname: "",
    maxMsize: 512 * 1024,
    handle: () => new Uint8Array(),
    close: rootClose,
  };
  const nixHandler: P9RawHandler = {
    attachAname: "",
    maxMsize: 512 * 1024,
    handle: () => new Uint8Array(),
    close: nixClose,
  };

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
    p9PortHandler(port, opts) {
      handlerCalls.push({ port, opts });
      if (port === rootChannel.port1) {
        order.push("p9PortHandler:root");
        return rootHandler;
      }
      order.push("p9PortHandler:nixstore");
      return nixHandler;
    },
    createKernel(opts) {
      order.push("createKernel");
      kernelOpts = opts;
      return Promise.resolve(vm);
    },
    attachWland: () => Promise.resolve(() => {}),
    bridgeVsock: () => () => {},
    portFs: () => ({}) as never,
    soundSinkOverPort: () => ({}) as never,
  });

  await dispatch(
    makeBootRequest({
      ninepRoot: {
        enabled: true,
        arch: "aarch64-linux",
        rootTag: "linuxroot",
        nixStoreTag: "nixstore",
        nixStoreAname: "/nix/store/aarch64-linux",
        rootPort: rootChannel.port1,
        nixStorePort: nixChannel.port1,
      },
    }),
  );

  expect(sent.some((m) => m.t === "booted")).toBe(true);
  // Both raw handlers must be created BEFORE createKernel so vsock port 564 registers before kernel.boot()
  expect(order).toEqual(["p9PortHandler:root", "p9PortHandler:nixstore", "createKernel"]);
  expect(handlerCalls).toEqual([
    {
      port: rootChannel.port1,
      opts: { attachAname: "", maxMsize: 512 * 1024, requestTimeout: 120_000, closePort: true },
    },
    {
      port: nixChannel.port1,
      opts: { attachAname: "", maxMsize: 512 * 1024, requestTimeout: 120_000, closePort: true },
    },
  ]);
  expect(kernelOpts?.disks).toBeUndefined();
  expect(kernelOpts?.distro).toMatchObject({ kind: "http", readOnly: true });
  expect(kernelOpts?.root9p).toEqual({
    source: rootHandler,
    aname: "linuxroot",
    cache: "none",
    readOnly: false,
    requestTimeout: 120_000,
    appendCmdline: false,
  });
  expect(kernelOpts?.p9Exports).toEqual({
    nixstore: {
      source: nixHandler,
      readOnly: true,
      requestTimeout: 120_000,
    },
  });
  // Only /mnt/yore is mounted post-boot; root + nixstore ride raw 9P over vsock port 564
  expect(mount).toHaveBeenCalledTimes(1);
  expect(mount.mock.calls[0]?.[0]).toBe("/mnt/yore");

  await dispatch({ t: "shutdown" });
  expect(rootClose).toHaveBeenCalledTimes(1);
  expect(nixClose).toHaveBeenCalledTimes(1);
  rootChannel.port2.close();
  nixChannel.port2.close();
});

test("early createKernel failure in ninepRoot mode still closes both raw p9PortHandlers cleanly", async () => {
  const sent: FromWorker[] = [];
  const rootClose = mock(() => {});
  const nixClose = mock(() => {});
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
    p9PortHandler(port) {
      return {
        handle: () => new Uint8Array(),
        close: port === rootChannel.port1 ? rootClose : nixClose,
      };
    },
    createKernel: () => Promise.reject(new Error("kernel boot aborted")),
    soundSinkOverPort: () => ({}) as never,
  });

  await dispatch(
    makeBootRequest({
      ninepRoot: {
        enabled: true,
        rootPort: rootChannel.port1,
        nixStorePort: nixChannel.port1,
      },
    }),
  );

  expect(sent.find((m) => m.t === "error")).toMatchObject({
    t: "error",
    op: "boot",
    message: "kernel boot aborted",
  });
  expect(rootClose).toHaveBeenCalledTimes(1);
  expect(nixClose).toHaveBeenCalledTimes(1);
  rootChannel.port2.close();
  nixChannel.port2.close();
});

test("ninepRoot readiness check fails boot loudly with diagnostic detail on base_shell fallback", async () => {
  const sent: FromWorker[] = [];
  const rootClose = mock(() => {});
  const nixClose = mock(() => {});
  const rootChannel = new MessageChannel();
  const nixChannel = new MessageChannel();
  const { vm, stop } = makeFakeVm({ disks: [{ persistent: false }] });
  (vm as unknown as { exec: ReturnType<typeof mock> }).exec = mock(() =>
    Promise.resolve({
      exitCode: 42,
      stdout: "",
      stderr: "upper=none\nwhy=failed to seed 9p root 'linuxroot' from /dev/wda (usr)\n",
    }),
  );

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
    p9PortHandler(port) {
      return {
        handle: () => new Uint8Array(),
        close: port === rootChannel.port1 ? rootClose : nixClose,
      };
    },
    createKernel: (opts) => {
      opts?.onOutput?.(
        new TextEncoder().encode(
          "cp: can't create '/mnt/etc/ssl/certs/NetLock.pem': Not a directory\r\n",
        ),
      );
      return Promise.resolve(vm);
    },
    attachWland: () => Promise.resolve(() => {}),
    bridgeVsock: () => () => {},
    portFs: () => ({}) as never,
    soundSinkOverPort: () => ({}) as never,
  });

  await dispatch(
    makeBootRequest({
      ninepRoot: {
        enabled: true,
        rootPort: rootChannel.port1,
        nixStorePort: nixChannel.port1,
      },
    }),
  );

  expect(sent.some((m) => m.t === "booted")).toBe(false);
  const err = sent.find((m) => m.t === "error");
  expect(err).toMatchObject({
    t: "error",
    op: "boot",
  });
  const errMessage = err?.t === "error" ? err.message : "";
  expect(errMessage).toContain("failed to seed 9p root 'linuxroot' from /dev/wda (usr)");
  expect(errMessage).toContain("guest boot console");
  expect(errMessage).toContain("cp: can't create '/mnt/etc/ssl/certs/NetLock.pem'");
  expect(stop).toHaveBeenCalledTimes(1);
  expect(rootClose).toHaveBeenCalledTimes(1);
  expect(nixClose).toHaveBeenCalledTimes(1);
  rootChannel.port2.close();
  nixChannel.port2.close();
});

test("vendored p9PortHandler + serve9p pass raw 9P2000.L frames over MessagePort, enforce ro nixstore, and close cleanly", async () => {
  const rootChannel = new MessageChannel();
  const nixChannel = new MessageChannel();
  const rootOps: Array<{ op: string; type?: number; aname?: string }> = [];
  const nixOps: Array<{ op: string; type?: number; aname?: string }> = [];

  function attachMockWorkerPort(
    port: MessagePort,
    log: Array<{ op: string; type?: number; aname?: string }>,
  ) {
    port.onmessage = (ev: MessageEvent<NinePRootPortRequest>) => {
      const req = ev.data;
      if (req.op === "close") {
        log.push({ op: "close" });
        const reply: NinePRootPortReply = { id: req.id, op: "close", ok: true };
        port.postMessage(reply);
        return;
      }
      if (req.op !== "frame") return;
      const decoded = decodeP9(new Uint8Array(req.data));
      log.push({
        op: "frame",
        type: decoded.type,
        aname: decoded.type === P9.Tattach ? decoded.aname : undefined,
      });
      let replyBytes: Uint8Array<ArrayBuffer>;
      if (decoded.type === P9.Tversion) {
        replyBytes = encodeP9({
          type: P9.Rversion,
          tag: decoded.tag,
          msize: Math.min(decoded.msize, 512 * 1024),
          version: P9_DOTL_VERSION,
        });
      } else if (decoded.type === P9.Tattach) {
        replyBytes = encodeP9({
          type: P9.Rattach,
          tag: decoded.tag,
          qid: { type: 0x80, version: 0, path: 1n },
        });
      } else {
        replyBytes = encodeP9({
          type: P9.Rlerror,
          tag: decoded.tag,
          ecode: P9_ERRNO.ENOSYS,
        });
      }
      const reply: NinePRootPortReply = {
        id: req.id,
        op: "frame",
        ok: true,
        data: replyBytes.buffer,
      };
      port.postMessage(reply, [replyBytes.buffer]);
    };
    port.start();
  }

  attachMockWorkerPort(rootChannel.port2, rootOps);
  attachMockWorkerPort(nixChannel.port2, nixOps);

  // Minimal fake Vsock to exercise the real vendored serve9p listener on port 564
  let listenedPort: number | undefined;
  let onAccept: ((conn: VsockConnection) => void) | undefined;
  const fakeVsock = {
    listen(port: number, cb: (conn: VsockConnection) => void) {
      listenedPort = port;
      onAccept = cb;
      return { close() {} };
    },
  } as unknown as Vsock;

  function openGuestStream() {
    let guestPush!: ReadableStreamDefaultController<Uint8Array>;
    const replies: Uint8Array[] = [];
    let wakeReply: (() => void) | undefined;
    let resolveClosed!: () => void;
    const closedPromise = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });
    const conn = {
      readable: new ReadableStream<Uint8Array>({
        start(c) {
          guestPush = c;
        },
      }),
      writable: new WritableStream<Uint8Array>({
        write(chunk) {
          replies.push(chunk.slice());
          wakeReply?.();
          wakeReply = undefined;
        },
      }),
      closed: closedPromise,
      close() {
        resolveClosed();
      },
      reset() {
        resolveClosed();
      },
    } as unknown as VsockConnection;
    onAccept?.(conn);
    return {
      async rpc(frame: Uint8Array) {
        guestPush.enqueue(frame);
        while (replies.length === 0) {
          await new Promise<void>((r) => {
            wakeReply = r;
          });
        }
        const next = replies.shift();
        if (!next) throw new Error("expected 9P reply");
        return decodeP9(next);
      },
      close() {
        guestPush.close();
        resolveClosed();
      },
    };
  }

  const server = serve9p(fakeVsock);
  expect(listenedPort).toBe(P9_PORT);

  const rootHandler = p9PortHandler(rootChannel.port1, {
    attachAname: "",
    maxMsize: 512 * 1024,
    closePort: true,
  });
  const nixHandler = p9PortHandler(nixChannel.port1, {
    attachAname: "",
    maxMsize: 512 * 1024,
    closePort: true,
  });
  server.addRaw("linuxroot", rootHandler, { readOnly: false });
  server.addRaw("nixstore", nixHandler, { readOnly: true });

  // 1. Guest mounts "linuxroot": Tversion + Tattach("linuxroot") -> forwarded with aname rewritten to ""
  const rootGuest = openGuestStream();
  const rver = await rootGuest.rpc(
    encodeP9({ type: P9.Tversion, tag: 0xffff, msize: 512 * 1024, version: P9_DOTL_VERSION }),
  );
  expect(rver).toMatchObject({ type: P9.Rversion, msize: 512 * 1024, version: P9_DOTL_VERSION });
  const ratt = await rootGuest.rpc(
    encodeP9({
      type: P9.Tattach,
      tag: 1,
      fid: 1,
      afid: P9_NOFID,
      uname: "root",
      aname: "linuxroot",
      n_uname: 0,
    }),
  );
  expect(ratt.type).toBe(P9.Rattach);
  expect(rootOps).toEqual([
    { op: "frame", type: P9.Tversion, aname: undefined },
    { op: "frame", type: P9.Tattach, aname: "" },
  ]);

  // 2. Guest mounts "nixstore" (readOnly: true): Tattach succeeds, mutating Tmkdir rejected with EROFS locally
  const nixGuest = openGuestStream();
  await nixGuest.rpc(
    encodeP9({ type: P9.Tversion, tag: 0xffff, msize: 512 * 1024, version: P9_DOTL_VERSION }),
  );
  const nixAtt = await nixGuest.rpc(
    encodeP9({
      type: P9.Tattach,
      tag: 1,
      fid: 1,
      afid: P9_NOFID,
      uname: "root",
      aname: "nixstore",
      n_uname: 0,
    }),
  );
  expect(nixAtt.type).toBe(P9.Rattach);
  const mkdirReply = await nixGuest.rpc(
    encodeP9({ type: P9.Tmkdir, tag: 2, dfid: 1, name: "forbidden", mode: 0o755, gid: 0 }),
  );
  expect(mkdirReply).toMatchObject({ type: P9.Rlerror, ecode: P9_ERRNO.EROFS });
  // Tmkdir never crossed the MessagePort because RawExport enforced readOnly
  expect(nixOps).toEqual([
    { op: "frame", type: P9.Tversion, aname: undefined },
    { op: "frame", type: P9.Tattach, aname: "" },
  ]);

  // 3. Closing the server triggers handler.close() and notifies both MessagePort servers
  server.close();
  await Bun.sleep(20);
  expect(rootOps.at(-1)).toEqual({ op: "close" });
  expect(nixOps.at(-1)).toEqual({ op: "close" });

  rootGuest.close();
  nixGuest.close();
  rootChannel.port2.close();
  nixChannel.port2.close();
});
