import { expect, test, mock } from "bun:test";
import { createUnkernelService } from "./unkernel-service.ts";
import type {
  FromWorker,
  ToWorker,
  EnginePorts,
} from "../../../platform/vendors/unkernel/protocol.ts";

function cmdline(m: ToWorker | undefined) {
  if (m?.t !== "boot") throw new Error("Expected boot");
  return m.cmdline;
}
function setup(
  fail = false,
  busy = false,
  shutdown: "ok" | "silent" | "timeout" = "ok",
  networkPreferred = false,
) {
  const posts: ToWorker[] = [];
  let emit!: (m: FromWorker) => void;
  let version: string | null = null;
  const notify = mock(() => {}),
    erase = mock(async () => {});
  const terminate = mock(() => {}),
    release = mock(() => Promise.resolve()),
    prune = mock(() => Promise.resolve());
  let enabled = false;
  const detach = mock(() => {});
  const enable = mock(() => {
    enabled = true;
    return Promise.resolve();
  });
  const addPort = mock(() => ({ id: "port1", detach }));
  const service = createUnkernelService({
    network: { enable, addPort, isEnabled: () => enabled, loadEnabledPref: () => networkPreferred },
    shutdownTimeoutMs: 15,
    startEngine: () => ({
      ports: { vsock: new MessageChannel().port1, net: new MessageChannel().port1 } as EnginePorts,
      on(cb) {
        emit = cb;
        return () => {};
      },
      terminate,
      post(m) {
        posts.push(m);
        if (m.t === "boot")
          queueMicrotask(() => {
            emit(
              fail
                ? { t: "error", message: "JSPI unavailable", op: "boot" }
                : { t: "booted", ms: 1 },
            );
          });
        if (m.t === "shutdown" && shutdown !== "silent")
          queueMicrotask(() => {
            emit(
              shutdown === "timeout"
                ? {
                    t: "error",
                    op: "shutdown",
                    message: "Changes disk sync timed out during shutdown",
                  }
                : { t: "exited" },
            );
          });
      },
    }),
    resolveImage: () =>
      Promise.resolve({
        version: "2",
        abi: 4,
        url: "https://example.org/d",
        bytes: 512,
        sha256: "abc",
      }),
    deps: {
      identity: () => Promise.resolve({ screenName: "Spíke!", host: "My PC" }),
      lock: () => Promise.resolve(busy ? null : { release }),
      persist: () => Promise.resolve(true),
      version: () => version,
      record: (v) => {
        version = v;
      },
      prune,
      erase,
      notify,
    },
  });
  return {
    service,
    detach,
    enable,
    addPort,
    terminate,
    release,
    prune,
    posts,
    emit: (m: FromWorker) => {
      emit(m);
    },
    notify,
    erase,
    old: () => {
      version = "1";
    },
  };
}
test("deduplicates boot, passes image, cache and sanitized identity", async () => {
  const { service, posts } = setup();
  const p = service.ensureBooted();
  expect(service.ensureBooted()).toBe(p);
  await p;
  expect(posts[0]).toMatchObject({
    imageUrl: "https://example.org/d",
    imageCache: "linux-debian-2",
    cmdline: "console=hvc0 rdinit=/init kw.wayland=1 yore.user=spike yore.host=my-pc",
  });
});
test("boot errors identify browser and lock contention", () => {
  expect(setup(true).service.ensureBooted()).rejects.toThrow("browser");
  expect(setup(false, true).service.ensureBooted()).rejects.toThrow("open in another tab");
});
test("pty input and data; synchronous page-hide sync", async () => {
  const { service, posts, emit } = setup();
  const shell = await service.openConsole();
  const bytes = new Uint8Array([42]);
  const data = mock(() => {});
  shell.onData(data);
  shell.write(bytes);
  const last = posts.at(-1);
  expect(last?.t).toBe("pty-input");
  if (last?.t !== "pty-input") throw Error();
  emit({ t: "pty-data", id: last.id, bytes });
  expect(data).toHaveBeenCalledWith(bytes);
  service.flushCachedDiskOnPageHide();
  expect(posts.at(-1)).toEqual({ t: "sync" });
});
test("reset reboots with system flag or deletes changes disk", async () => {
  const { service, posts, erase } = setup();
  await service.ensureBooted();
  await service.reset({ deleteHome: false });
  expect(posts.map((m) => m.t)).toEqual(["boot", "shutdown", "boot"]);
  expect(cmdline(posts.at(-1))).toContain("yore.reset=system");
  await service.reset({ deleteHome: true });
  expect(erase).toHaveBeenCalledTimes(1);
});
test("new image notifies and resets once", async () => {
  const { service, posts, old, notify } = setup();
  old();
  await service.ensureBooted();
  expect(cmdline(posts[0])).toContain("yore.reset=system");
  await service.shutdown();
  await service.ensureBooted();
  expect(cmdline(posts.at(-1))).not.toContain("yore.reset");
  expect(notify).toHaveBeenCalledTimes(1);
});

for (const shutdown of ["timeout", "silent"] as const) {
  test(
    "reset and quit complete when shutdown is " + shutdown,
    async () => {
      const f = setup(false, false, shutdown);
      await f.service.ensureBooted();
      await f.service.reset({ deleteHome: true });
      expect(f.erase).toHaveBeenCalledTimes(1);
      expect(f.service.isBooted()).toBe(true);
      await f.service.shutdown();
      expect(f.terminate).toHaveBeenCalledTimes(2);
      expect(f.release).toHaveBeenCalledTimes(1);
    },
    300,
  );
}
test("prunes obsolete pieces only after the new guest boots", async () => {
  const failed = setup(true);
  failed.old();
  await failed.service.ensureBooted().catch(() => {});
  expect(failed.prune).not.toHaveBeenCalled();
  const f = setup();
  f.old();
  await f.service.ensureBooted();
  expect(f.prune).toHaveBeenCalledWith("2");
});

test("disabled LAN omits the Debian device", async () => {
  const { service, posts, enable, addPort } = setup();
  await service.ensureBooted();
  expect(posts[0]).toMatchObject({ networkEnabled: false });
  expect(enable).not.toHaveBeenCalled();
  expect(addPort).not.toHaveBeenCalled();
  await service.shutdown();
});

test("transient LAN enable attaches the guest and shutdown detaches", async () => {
  const { service, posts, enable, addPort, detach } = setup(false, false, "ok", true);
  await service.ensureBooted();
  expect(enable).toHaveBeenCalledWith({ persist: false });
  expect(addPort).toHaveBeenCalledWith(expect.anything(), { mac: "52:54:00:cb:00:03" });
  expect(posts[0]).toMatchObject({ networkEnabled: true });
  await service.shutdown();
  expect(detach).toHaveBeenCalledTimes(1);
});
