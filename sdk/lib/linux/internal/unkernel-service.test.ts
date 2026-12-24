import { expect, test, mock } from "bun:test";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import { createUnkernelService } from "./unkernel-service.ts";
import { LinuxStoppedError } from "./stopped.ts";
import { failureMessage } from "../../../platform/vendors/unkernel/dispatch.ts";
import { UnsupportedJspiError } from "../../../platform/vendors/unkernel/protocol.ts";
import { DebianImageUnavailableError } from "../../../system/packages/internal/linux-debian-channel.ts";
import type {
  FromWorker,
  ToWorker,
  EnginePorts,
} from "../../../platform/vendors/unkernel/protocol.ts";

function cmdline(m: ToWorker | undefined) {
  if (m?.t !== "boot") throw new Error("Expected boot");
  return m.cmdline;
}
type ServiceDeps = NonNullable<NonNullable<Parameters<typeof createUnkernelService>[0]>["deps"]>;
function setup(
  fail = false,
  busy = false,
  shutdown: "ok" | "silent" | "timeout" = "ok",
  networkPreferred = false,
  options: NonNullable<Parameters<typeof createUnkernelService>[0]> = {},
  beforeBooted = () => {},
  execReply: FromWorker = { t: "launched" },
) {
  const posts: ToWorker[] = [];
  let emit!: (m: FromWorker) => void;
  let version: string | null = null;
  let pendingReset = false;
  const notify = mock(() => {}),
    erase = mock(async () => {}),
    checkSupport = mock(() =>
      fail ? Promise.reject(new UnsupportedJspiError()) : Promise.resolve(),
    );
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
  const networkListeners = new Set<() => void>();
  const devices: string[] = [];
  function device(name: string) {
    devices.push(name);
    return () => {
      devices.push("stop " + name);
    };
  }
  const deps: ServiceDeps = {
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
    pendingReset: () => pendingReset,
    setPendingReset: (p) => {
      pendingReset = p;
    },
    checkSupport,
  };
  let netPeer: MessagePort | undefined;
  let startCount = 0;
  const service = createUnkernelService({
    network: {
      enable,
      addPort,
      isEnabled: () => enabled,
      loadEnabledPref: () => networkPreferred,
      onStateChange(fn) {
        networkListeners.add(fn);
        return () => networkListeners.delete(fn);
      },
    },
    attach: {
      gpu: () => device("gpu"),
      sound: () => device("sound"),
      files: () => device("files"),
      wayland: () =>
        Promise.resolve(
          Object.assign(device("wayland"), {
            expectTrayPopup() {},
          }),
        ),
    },
    memoryMiB: () => 2048,
    cpus: () => 4,
    shutdownTimeoutMs: 15,
    startEngine: () => {
      startCount++;
      const netChannel = new MessageChannel();
      netPeer = netChannel.port2;
      return {
        ports: {
          wayland: new MessageChannel().port1,
          vsock: new MessageChannel().port1,
          net: netChannel.port1,
        } as EnginePorts,
        on(cb) {
          emit = cb;
          return () => {};
        },
        terminate,
        post(m) {
          posts.push(m);
          if (m.t === "check-support")
            queueMicrotask(() => {
              emit(fail ? failureMessage(m, new UnsupportedJspiError()) : { t: "supported" });
            });
          if (m.t === "exec-detached")
            queueMicrotask(() => {
              emit(execReply);
            });
          if (m.t === "boot")
            queueMicrotask(() => {
              beforeBooted();
              emit(
                fail
                  ? {
                      t: "error",
                      message: "JSPI unavailable",
                      code: "unsupported-jspi",
                      op: "boot",
                    }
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
      };
    },
    resolveImage: () =>
      Promise.resolve({
        version: "2",
        abi: 4,
        url: "https://example.org/d",
        bytes: 512,
        sha256: "abc",
      }),
    deps,
    ninepRoot: false,
    ...options,
  });
  return {
    service,
    deps: () => deps,
    devices,
    checkSupport,
    startCount: () => startCount,
    netPeer: () => netPeer,
    networkListenerCount: () => networkListeners.size,
    setNetwork(on: boolean) {
      enabled = on;
      for (const fn of networkListeners) fn();
    },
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
test("applicationsDir is /Linux/usr/share/applications", () => {
  expect(setup().service.applicationsDir()).toBe("/Linux/usr/share/applications");
});
test("launchGuestApp posts exec-detached with the exact cmd", async () => {
  const { service, posts } = setup();
  const cmd = 'mousepad "/home/spike/notes and ideas.txt"';
  await service.launchGuestApp(cmd);
  expect(posts.at(-1)).toEqual({ t: "exec-detached", cmd });
  await service.shutdown();
});
test("an early detached exit notifies Linux without shutting it down", async () => {
  const { service, emit, notify } = setup();
  await service.launchGuestApp("missing-app");
  emit({
    t: "exec-exit",
    cmd: "missing-app",
    code: 127,
    stderrTail: "sh: missing-app: not found\n",
  });
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledWith(
    "Couldn’t open “missing-app” (exit status 127): sh: missing-app: not found",
  );
  expect(service.isBooted()).toBe(true);
  await service.shutdown();
});
test("a detached spawn error rejects the launch for the app to notify", async () => {
  const { service, notify } = setup(false, false, "ok", false, {}, undefined, {
    t: "error",
    op: "exec-detached",
    message: "guest unavailable",
  });
  const error = await service.launchGuestApp("mousepad").catch((err: unknown) => err);
  expect(error).toEqual(new Error("guest unavailable"));
  expect(notify).not.toHaveBeenCalled();
  expect(service.isBooted()).toBe(true);
  await service.shutdown();
});
for (const step of ["asked for", "resolving the image", "loading the windows", "booting"] as const)
  test("a stop while Debian is " + step + " ends in stopped, never in ready", async () => {
    const stages: string[] = [];
    let stopping: Promise<void> | undefined;
    const stopHere = () => {
      stopping ??= f.service.shutdown();
    };
    const lateStop = mock(() => {});
    let finishLoading!: () => void;
    const loading = new Promise<void>((resolve) => {
      finishLoading = resolve;
    });
    const f = setup(
      false,
      false,
      "ok",
      false,
      {
        onBootProgress(p) {
          stages.push(p.stage);
        },
        ...(step === "resolving the image"
          ? {
              resolveImage: () => {
                stopHere();
                return new Promise<never>(() => {});
              },
            }
          : {}),
        ...(step === "loading the windows"
          ? {
              attach: {
                gpu: () => () => {},
                sound: () => () => {},
                files: () => () => {},
                wayland: async () => {
                  stopHere();
                  await loading;
                  return Object.assign(lateStop, { expectTrayPopup() {} });
                },
              },
            }
          : {}),
      },
      step === "booting" ? stopHere : undefined,
    );
    const start = f.service.ensureBooted().catch((error: unknown) => error);
    if (step === "asked for") stopHere();
    expect(await start).toBeInstanceOf(LinuxStoppedError);
    await stopping;
    expect(stages).toEqual(step === "asked for" ? ["stopped"] : ["preparing", "stopped"]);
    expect(f.service.isStarting()).toBe(false);
    expect(f.service.isBooted()).toBe(false);
    expect(f.release).toHaveBeenCalledTimes(step === "asked for" ? 0 : 1);
    finishLoading();
    await Bun.sleep(1);
    expect(lateStop).toHaveBeenCalledTimes(step === "loading the windows" ? 1 : 0);
    expect(stages.at(-1)).toBe("stopped");
  });
test("Debian starts again after a stop during its start", async () => {
  const stages: string[] = [];
  const f = setup(false, false, "ok", false, {
    onBootProgress(p) {
      stages.push(p.stage);
    },
  });
  const first = f.service.ensureBooted().catch((error: unknown) => error);
  const stopping = f.service.shutdown();
  await f.service.ensureBooted();
  expect(await first).toBeInstanceOf(LinuxStoppedError);
  await stopping;
  expect(stages).toEqual(["stopped", "preparing", "ready"]);
  expect(f.service.isBooted()).toBe(true);
  await f.service.shutdown();
  expect(stages.at(-1)).toBe("stopped");
});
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
test("a cold full Reset checks support without spawning a probe worker before erasing and booting", async () => {
  const f = setup();
  await f.service.reset({ deleteHome: true });
  expect(f.checkSupport).toHaveBeenCalledTimes(1);
  expect(f.startCount()).toBe(1);
  expect(f.posts.map((m) => m.t)).toEqual(["boot"]);
  expect(f.erase).toHaveBeenCalledTimes(1);
  expect(f.service.isBooted()).toBe(true);
  await f.service.shutdown();
});
test("a stop during a Reset says stopped, and the Reset is done", async () => {
  const stages: string[] = [];
  const f = setup(false, false, "ok", false, {
    onBootProgress(p) {
      stages.push(p.stage);
    },
  });
  let stopping: Promise<void> | undefined;
  f.erase.mockImplementation(() => {
    stopping = f.service.shutdown();
    return Promise.resolve();
  });
  await f.service.reset({ deleteHome: true });
  await stopping;
  expect(stages).toEqual(["stopped"]);
  expect(f.service.isBooted()).toBe(false);
  expect(f.startCount()).toBe(0);
  expect(f.release).toHaveBeenCalledTimes(1);
  // One that finds nothing under way says nothing.
  await f.service.shutdown();
  expect(stages).toEqual(["stopped"]);
});
test("an unsupported cold Reset leaves both the changes disk and system untouched without spawning a worker", async () => {
  for (const deleteHome of [true, false]) {
    const f = setup(true);
    const error = await f.service.reset({ deleteHome }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnsupportedJspiError);
    expect(f.checkSupport).toHaveBeenCalledTimes(1);
    expect(f.startCount()).toBe(0);
    expect(f.posts).toEqual([]);
    expect(f.erase).not.toHaveBeenCalled();
    expect(f.release).toHaveBeenCalledTimes(1);
  }
});
test("boot errors identify browser and lock contention", () => {
  expect(setup(true).service.ensureBooted()).rejects.toBeInstanceOf(UnsupportedJspiError);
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
test("a first boot prunes nothing and never waits on the download lock", async () => {
  const f = setup();
  await f.service.ensureBooted();
  expect(f.service.isBooted()).toBe(true);
  expect(f.prune).not.toHaveBeenCalled();
  await f.service.shutdown();
});
test("a held download lock delays the prune, not boot readiness", async () => {
  let unlock!: () => void;
  const held = new Promise<void>((resolve) => {
    unlock = resolve;
  });
  const prune = mock(() => held);
  const stages: string[] = [];
  const f = setup(false, false, "ok", false, {
    onBootProgress(p) {
      stages.push(p.stage);
    },
  });
  f.old();
  const deps = f.deps();
  deps.prune = prune;
  await f.service.ensureBooted();
  expect(f.service.isBooted()).toBe(true);
  expect(stages.at(-1)).toBe("ready");
  expect(prune).toHaveBeenCalledWith("2");
  unlock();
  await held;
  await f.service.shutdown();
});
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

const ctl = {
  openApp() {},
  openPath() {},
  isAppId() {
    return false;
  },
  getClipboard() {},
  setClipboard() {},
  notify() {},
};
function trackedServices(events: string[]) {
  function start(name: string) {
    events.push(name);
    return () => {
      events.push("stop " + name);
    };
  }
  return {
    serveCtlVsock: () => start("ctl"),
    serveGuestFs: () => start("fs"),
    serveGuestTray: () => start("tray"),
  };
}
for (const end of ["shutdown", "reset", "worker death", "late boot failure"] as const) {
  test("vsock service lifecycle on " + end, async () => {
    const events: string[] = [];
    const f = setup(
      false,
      false,
      "ok",
      false,
      {
        ctl,
        services: trackedServices(events),
        onBootProgress(p) {
          if (end === "late boot failure" && p.stage === "ready") throw Error("finish boot");
        },
      },
      () => {
        events.push("booted");
      },
    );
    const started = ["booted", "ctl", "fs", "tray"];
    const stopped = [...started, "stop tray", "stop fs", "stop ctl"];
    if (end === "late boot failure") {
      const error = await f.service.ensureBooted().catch((e: unknown) => e);
      expect(error).toEqual(new Error("finish boot"));
    } else {
      await f.service.ensureBooted();
      expect(events).toEqual(started);
      if (end === "shutdown") await f.service.shutdown();
      if (end === "reset") await f.service.reset({ deleteHome: false });
      if (end === "worker death") f.emit({ t: "error", message: "worker died" });
    }
    expect(events).toEqual(end === "reset" ? [...stopped, ...started] : stopped);
    if (end === "reset") await f.service.shutdown();
  });
}
test("rejected boot starts no vsock services", async () => {
  const events: string[] = [];
  const f = setup(true, false, "ok", false, { ctl, services: trackedServices(events) });
  const error = await f.service.ensureBooted().catch((e: unknown) => e);
  expect(String(error)).toContain("browser");
  expect(events).toEqual([]);
});
test("absent ctl seams skip ctl and failed fs startup still allows tray and boot", async () => {
  const events: string[] = [];
  const services = trackedServices(events);
  services.serveGuestFs = () => {
    events.push("fs failed");
    throw Error("fs start");
  };
  const f = setup(false, false, "ok", false, { services });
  await f.service.ensureBooted();
  expect(f.service.isBooted()).toBe(true);
  await f.service.shutdown();
  expect(events).toEqual(["fs failed", "tray", "stop tray"]);
});

test("guest RAM and vCPUs come from the sizing rules", async () => {
  const { service, posts } = setup();
  await service.ensureBooted();
  expect(posts[0]).toMatchObject({ memoryMiB: 2048, cpus: 4 });
  await service.shutdown();
});

test("turning the network on after a boot without a NIC asks for a restart, once", async () => {
  const f = setup();
  await f.service.ensureBooted();
  f.setNetwork(true);
  f.setNetwork(false);
  f.setNetwork(true);
  expect(f.notify.mock.calls).toEqual([["Restart Linux to connect it to the network."]]);
  expect(f.addPort).not.toHaveBeenCalled();
  await f.service.shutdown();
  f.setNetwork(false);
  f.setNetwork(true);
  expect(f.notify).toHaveBeenCalledTimes(1);
});

test("a guest booted with a NIC follows the link and never asks for a restart", async () => {
  const f = setup(false, false, "ok", true);
  await f.service.ensureBooted();
  f.setNetwork(false);
  f.setNetwork(true);
  expect(f.notify).not.toHaveBeenCalled();
  await f.service.shutdown();
});

const devicesUp = ["sound", "wayland", "files"];
const devicesDown = ["stop files", "stop wayland", "stop sound"];
for (const end of ["shutdown", "reset", "worker death", "rejected boot"] as const) {
  test("sound, Wayland and /mnt/yore start before boot and stop on " + end, async () => {
    const f = setup(end === "rejected boot");
    if (end === "rejected boot") {
      await f.service.ensureBooted().catch(() => {});
      expect(f.devices).toEqual([...devicesUp, ...devicesDown]);
      return;
    }
    await f.service.ensureBooted();
    expect(f.devices).toEqual(devicesUp);
    if (end === "shutdown") await f.service.shutdown();
    if (end === "reset") await f.service.reset({ deleteHome: false });
    if (end === "worker death") f.emit({ t: "error", message: "worker died" });
    await Promise.resolve();
    expect(f.devices).toEqual(
      end === "reset"
        ? [...devicesUp, ...devicesDown, ...devicesUp]
        : [...devicesUp, ...devicesDown],
    );
    if (end === "reset") await f.service.shutdown();
  });
}

test("the GPU attaches only with GL scanout and a failing device does not stop boot", async () => {
  const events: string[] = [];
  const f = setup(false, false, "ok", false, {
    attach: {
      gpu: () => {
        events.push("gpu");
        return () => {};
      },
      sound: () => {
        throw Error("no audio");
      },
      files: () => {
        events.push("files");
        return () => {
          events.push("stop files");
        };
      },
      wayland: () => Promise.reject(Error("no display")),
    },
  });
  await f.service.ensureBooted();
  expect(f.service.isBooted()).toBe(true);
  expect(events).toEqual(["files"]);
  await f.service.shutdown();
  expect(events).toEqual(["files", "stop files"]);
});

test("with GL scanout on, the GPU starts before boot and stops on shutdown and on a failed boot", async () => {
  const unbind = bindTestStorage(new Map([["yore.linux.glScanout", "1"]]));
  try {
    const f = setup();
    await f.service.ensureBooted();
    expect(f.devices).toEqual(["gpu", ...devicesUp]);
    await f.service.shutdown();
    expect(f.devices).toEqual(["gpu", ...devicesUp, ...devicesDown, "stop gpu"]);
    const failed = setup(true);
    await failed.service.ensureBooted().catch(() => {});
    expect(failed.devices).toEqual(["gpu", ...devicesUp, ...devicesDown, "stop gpu"]);
  } finally {
    unbind();
  }
});

test("pending reset survives a failed boot and reload, then clears after succeeding", async () => {
  const store = new Map<string, string>();
  const unbind = bindTestStorage(store);
  try {
    let failBoot = true;
    const makeService = () => {
      const posts: ToWorker[] = [];
      let emit!: (m: FromWorker) => void;
      const svc = createUnkernelService({
        ninepRoot: false,
        deps: {
          identity: () => Promise.resolve({ screenName: "alice", host: "yore" }),
          lock: () => Promise.resolve({ release: () => Promise.resolve() }),
          persist: () => Promise.resolve(true),
          version: () => "2",
          record: () => {},
          erase: () => Promise.resolve(),
          prune: () => Promise.resolve(),
          notify: () => {},
          checkSupport: () => Promise.resolve(),
        },
        attach: {
          gpu: () => () => {},
          sound: () => () => {},
          files: () => () => {},
          wayland: () => Promise.resolve(Object.assign(() => {}, { expectTrayPopup() {} })),
        },
        network: {
          enable: () => Promise.resolve(),
          addPort: () => ({ id: "p", detach() {} }),
          isEnabled: () => false,
          loadEnabledPref: () => false,
          onStateChange: () => () => {},
        },
        resolveImage: () =>
          Promise.resolve({
            version: "2",
            abi: 4,
            url: "https://example.org/d",
            bytes: 512,
            sha256: "abc",
          }),
        startEngine: () => ({
          ports: {
            wayland: new MessageChannel().port1,
            vsock: new MessageChannel().port1,
            net: new MessageChannel().port1,
          } as EnginePorts,
          on(cb) {
            emit = cb;
            return () => {};
          },
          terminate() {},
          post(m) {
            posts.push(m);
            if (m.t === "boot")
              queueMicrotask(() => {
                emit(
                  failBoot
                    ? { t: "error", op: "boot", message: "offline" }
                    : { t: "booted", ms: 1 },
                );
              });
            if (m.t === "shutdown")
              queueMicrotask(() => {
                emit({ t: "exited" });
              });
          },
        }),
      });
      return { svc, posts };
    };
    const first = makeService();
    await first.svc.reset({ deleteHome: false }).catch(() => {});
    expect(cmdline(first.posts[0])).toContain("yore.reset=system");

    // Simulate reload: fresh service instance picks up persisted pendingReset
    failBoot = false;
    const second = makeService();
    await second.svc.ensureBooted();
    expect(cmdline(second.posts[0])).toContain("yore.reset=system");
    await second.svc.shutdown();

    // Next boot after success no longer carries yore.reset=system
    await second.svc.ensureBooted();
    expect(cmdline(second.posts.at(-1))).not.toContain("yore.reset");
    await second.svc.shutdown();
  } finally {
    unbind();
  }
});

test("image-change notice is not repeated across failed retries for the same version", async () => {
  const f = setup(true);
  f.old();
  await f.service.ensureBooted().catch(() => {});
  await f.service.ensureBooted().catch(() => {});
  expect(f.notify).toHaveBeenCalledTimes(1);
});

test("image-unavailable boot error maps to DebianImageUnavailableError and sets fallbackOffered", async () => {
  const progress: Array<{ stage: string; fallbackOffered?: boolean }> = [];
  const f = setup(false, false, "ok", false, {
    onBootProgress(p) {
      progress.push({
        stage: p.stage,
        fallbackOffered: p.stage === "error" ? p.fallbackOffered : undefined,
      });
    },
    startEngine: () => {
      let emit!: (m: FromWorker) => void;
      return {
        ports: {
          wayland: new MessageChannel().port1,
          vsock: new MessageChannel().port1,
          net: new MessageChannel().port1,
        } as EnginePorts,
        on(cb) {
          emit = cb;
          return () => {};
        },
        terminate() {},
        post(m) {
          if (m.t === "boot")
            queueMicrotask(() => {
              emit({
                t: "error",
                op: "boot",
                code: "image-unavailable",
                message: "offline piece miss",
              });
            });
        },
      };
    },
  });
  const err = await f.service.ensureBooted().catch((e: unknown) => e);
  expect(err).toBeInstanceOf(DebianImageUnavailableError);
  expect((err as DebianImageUnavailableError).reason).toBe("unreachable");
  expect(progress.at(-1)).toEqual({ stage: "error", fallbackOffered: true });
});

test("mid-session image-fetch-error notifies the host", async () => {
  const f = setup();
  await f.service.ensureBooted();
  f.emit({ t: "image-fetch-error", message: "Couldn't load part of the Debian system image" });
  expect(f.notify).toHaveBeenCalledWith("Couldn't load part of the Debian system image");
  await f.service.shutdown();
});

test("early pty-data and pty-exit before onData are buffered and delivered", async () => {
  const f = setup();
  const shell = await f.service.openConsole();
  const openMsg = f.posts.find((m) => m.t === "pty-open");
  if (openMsg?.t !== "pty-open") throw new Error("expected pty-open");
  f.emit({ t: "pty-data", id: openMsg.id, bytes: new TextEncoder().encode("hello ") });
  f.emit({ t: "pty-exit", id: openMsg.id, code: 0 });
  const chunks: string[] = [];
  shell.onData((bytes) => {
    chunks.push(new TextDecoder().decode(bytes));
  });
  expect(chunks.join("")).toContain("hello ");
  expect(chunks.join("")).toContain("exited with status 0");
  await f.service.shutdown();
});

test("network link-follow delivers initial link up, toggles, and stops after shutdown", async () => {
  const f = setup(false, false, "ok", true);
  const events: unknown[] = [];
  await f.service.ensureBooted();
  const peer = f.netPeer();
  if (!peer) throw new Error("expected net peer");
  peer.onmessage = (e) => {
    events.push(e.data);
  };
  await Bun.sleep(10);
  expect(events).toEqual([{ link: true }]);
  f.setNetwork(false);
  f.setNetwork(true);
  await Bun.sleep(10);
  expect(events).toEqual([{ link: true }, { link: false }, { link: true }]);
  await f.service.shutdown();
  expect(f.networkListenerCount()).toBe(0);
  f.setNetwork(false);
  await Bun.sleep(10);
  expect(events).toEqual([{ link: true }, { link: false }, { link: true }]);
});

test("network enable() rejection degrades cleanly without attaching a NIC", async () => {
  const addPort = mock(() => ({ id: "port1", detach: mock(() => {}) }));
  const enable = mock(() => Promise.reject(new Error("vnet failed")));
  const f = setup(false, false, "ok", true, {
    network: {
      enable,
      addPort,
      isEnabled: () => false,
      loadEnabledPref: () => true,
      onStateChange: () => () => {},
    },
  });
  await f.service.ensureBooted();
  expect(enable).toHaveBeenCalledTimes(1);
  expect(addPort).not.toHaveBeenCalled();
  expect(f.posts[0]).toMatchObject({ t: "boot", networkEnabled: false });
  expect(f.service.isBooted()).toBe(true);
  await f.service.shutdown();
});

test("failed boot after NIC attach detaches the port and unsubscribes from link changes", async () => {
  const f = setup(true, false, "ok", true);
  await f.service.ensureBooted().catch(() => {});
  expect(f.addPort).toHaveBeenCalledTimes(1);
  expect(f.detach).toHaveBeenCalledTimes(1);
  expect(f.networkListenerCount()).toBe(0);
});

test("default ninepRoot boots with rootfstype=9p + dual MessageChannel ports, disposes on shutdown, and resets only debian root folder", async () => {
  const rootCh = new MessageChannel();
  const nixCh = new MessageChannel();
  const dispose = mock(() => Promise.resolve());
  const removedPaths: string[] = [];
  const entries = new Map<string, "file" | "folder">([
    ["/Home/Library/linux", "folder"],
    ["/Home/Library/linux/debian", "folder"],
    ["/Home/Library/linux/debian/etc", "folder"],
    ["/Home/Library/linux/debian/etc/hosts", "file"],
    ["/Home/Library/linux/debian/etc/init.d", "folder"],
    ["/Home/Library/linux/debian/etc/init.d/yore-guest", "file"],
    ["/Home/Library/linux/debian/home", "folder"],
    ["/Home/Library/linux/debian/home/spike", "folder"],
    ["/Home/Library/linux/debian/home/spike/keep.txt", "file"],
    ["/Home/Library/linux/nommu", "folder"],
    ["/Home/Library/linux/nommu/root", "folder"],
    ["/Home/Library/linux/nommu/root/nix-only", "file"],
  ]);
  const resetVfs = {
    stat(path: string) {
      const t = entries.get(path);
      return Promise.resolve(t ? { type: t } : null);
    },
    list(path: string) {
      const prefix = `${path}/`;
      return Promise.resolve(
        [...entries.entries()]
          .filter(([p]) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/"))
          .map(([p, type]) => ({ path: p, name: p.slice(prefix.length), type })),
      );
    },
    remove(path: string) {
      removedPaths.push(path);
      entries.delete(path);
      return Promise.resolve();
    },
  };

  const { buildNinePMountPlan, buildNinePRootCmdline } = await import("./ninep-boot-plan.ts");
  const plan = buildNinePMountPlan({ engine: "debian" });
  const startSession = mock(() =>
    Promise.resolve({
      plan,
      client: {} as never,
      rootChannel: {
        cid: 1,
        msize: 512 * 1024,
        mountTag: "linuxroot",
        aname: "/debian",
        cacheMode: "none" as const,
        readOnly: false,
        port: rootCh.port1,
      },
      nixStoreChannel: {
        cid: 2,
        msize: 512 * 1024,
        mountTag: "nixstore",
        aname: "/nix/store/aarch64-linux",
        cacheMode: "loose" as const,
        readOnly: true,
        port: nixCh.port1,
      },
      buildCmdline: (extra?: { user?: string; host?: string; reset?: "system" }) =>
        buildNinePRootCmdline({ engine: "debian", plan, ...extra }),
      createDualMountServer: () => ({}) as never,
      stats: () => Promise.resolve({} as never),
      dispose,
    }),
  );

  const f = setup(false, false, "ok", false, {
    ninepRoot: {
      enabled: true,
      startSession: startSession as never,
      resetVfs,
    },
  });

  await f.service.ensureBooted();
  expect(startSession).toHaveBeenCalledTimes(1);
  const bootMsg = f.posts.find((m) => m.t === "boot");
  expect(bootMsg?.t).toBe("boot");
  if (bootMsg?.t === "boot") {
    expect(bootMsg.cmdline).toContain("rootfstype=9p");
    expect(bootMsg.cmdline).toContain("yore.switch_root=1");
    expect(bootMsg.cmdline).toContain("cache=none");
    expect(bootMsg.cmdline).toContain("cache=loose,ro");
    expect(bootMsg.ninepRoot).toMatchObject({
      enabled: true,
      arch: "aarch64-linux",
      rootTag: "linuxroot",
      nixStoreTag: "nixstore",
      nixStoreAname: "/nix/store/aarch64-linux",
      rootPort: rootCh.port1,
      nixStorePort: nixCh.port1,
    });
  }

  // System reset (deleteHome: false) disposes 9P worker, deletes Debian system files, and preserves debian/home/ and sibling engines
  await f.service.reset({ deleteHome: false });
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(removedPaths).toContain("/Home/Library/linux/debian/etc/hosts");
  expect(removedPaths).toContain("/Home/Library/linux/debian/etc");
  expect(entries.has("/Home/Library/linux/debian/home/spike/keep.txt")).toBe(true);
  expect(entries.has("/Home/Library/linux/nommu/root/nix-only")).toBe(true);

  // Full reset (deleteHome: true) deletes /Home/Library/linux/debian while leaving sibling engines intact
  await f.service.reset({ deleteHome: true });
  expect(entries.has("/Home/Library/linux/debian")).toBe(false);
  expect(entries.has("/Home/Library/linux/nommu/root/nix-only")).toBe(true);

  await f.service.shutdown();
  rootCh.port2.close();
  nixCh.port2.close();
});

test("createUnkernelService respects yore.linux.ninepRoot='0' opt-out to legacy disk-image path", async () => {
  const store = new Map<string, string>([["yore.linux.ninepRoot", "0"]]);
  const unbind = bindTestStorage(store);
  try {
    const f = setup(false, false, "ok", false, { ninepRoot: undefined });
    await f.service.ensureBooted();
    const bootMsg = f.posts.find((m) => m.t === "boot");
    expect(bootMsg?.t).toBe("boot");
    if (bootMsg?.t === "boot") {
      expect(bootMsg.ninepRoot).toBeUndefined();
      expect(bootMsg.cmdline).not.toContain("rootfstype=9p");
    }
    await f.service.shutdown();
  } finally {
    unbind();
  }
});

test("createUnkernelService cleans an interrupted cold 9P seed while preserving home/", async () => {
  const rootCh = new MessageChannel();
  const nixCh = new MessageChannel();
  const entries = new Map<string, "file" | "folder">([
    ["/Home/Library/linux", "folder"],
    ["/Home/Library/linux/debian", "folder"],
    ["/Home/Library/linux/debian/bin", "file"],
    ["/Home/Library/linux/debian/usr", "folder"],
    ["/Home/Library/linux/debian/usr/bin", "folder"],
    ["/Home/Library/linux/debian/home", "folder"],
    ["/Home/Library/linux/debian/home/spike", "folder"],
    ["/Home/Library/linux/debian/home/spike/keep.txt", "file"],
  ]);
  const resetVfs = {
    stat(path: string) {
      const t = entries.get(path);
      return Promise.resolve(t ? { type: t } : null);
    },
    list(path: string) {
      const prefix = `${path}/`;
      return Promise.resolve(
        [...entries.entries()]
          .filter(([p]) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/"))
          .map(([p, type]) => ({ path: p, name: p.slice(prefix.length), type })),
      );
    },
    remove(path: string) {
      entries.delete(path);
      return Promise.resolve();
    },
  };
  const { buildNinePMountPlan, buildNinePRootCmdline } = await import("./ninep-boot-plan.ts");
  const plan = buildNinePMountPlan({ engine: "debian" });
  const startSession = mock(() =>
    Promise.resolve({
      plan,
      client: {} as never,
      rootChannel: {
        cid: 1,
        msize: 512 * 1024,
        mountTag: "linuxroot",
        aname: "/debian",
        cacheMode: "none" as const,
        readOnly: false,
        port: rootCh.port1,
      },
      nixStoreChannel: {
        cid: 2,
        msize: 512 * 1024,
        mountTag: "nixstore",
        aname: "/nix/store/aarch64-linux",
        cacheMode: "loose" as const,
        readOnly: true,
        port: nixCh.port1,
      },
      buildCmdline: (extra?: { user?: string; host?: string; reset?: "system" }) =>
        buildNinePRootCmdline({ engine: "debian", plan, ...extra }),
      createDualMountServer: () => ({}) as never,
      stats: () => Promise.resolve({} as never),
      dispose: () => Promise.resolve(),
    }),
  );

  const f = setup(false, false, "ok", false, {
    ninepRoot: {
      enabled: true,
      startSession: startSession as never,
      resetVfs,
    },
  });
  await f.service.ensureBooted();
  expect(entries.has("/Home/Library/linux/debian/bin")).toBe(false);
  expect(entries.has("/Home/Library/linux/debian/usr")).toBe(false);
  expect(entries.has("/Home/Library/linux/debian/home/spike/keep.txt")).toBe(true);
  await f.service.shutdown();
  rootCh.port2.close();
  nixCh.port2.close();
});
