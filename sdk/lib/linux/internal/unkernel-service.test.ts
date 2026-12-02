import { expect, test, mock } from "bun:test";
import { createUnkernelService } from "./unkernel-service.ts";
import { failureMessage } from "../../../platform/vendors/unkernel/dispatch.ts";
import { UnsupportedJspiError } from "../../../platform/vendors/unkernel/protocol.ts";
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
  };
  const service = createUnkernelService({
    network: { enable, addPort, isEnabled: () => enabled, loadEnabledPref: () => networkPreferred },
    shutdownTimeoutMs: 15,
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
                ? { t: "error", message: "JSPI unavailable", code: "unsupported-jspi", op: "boot" }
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
    deps,
    ...options,
  });
  return {
    service,
    deps: () => deps,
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
    'Couldn\'t launch "missing-app" — exit status 127: sh: missing-app: not found',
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
test("a cold full Reset checks worker support before erasing and booting", async () => {
  const f = setup();
  await f.service.reset({ deleteHome: true });
  expect(f.posts.map((m) => m.t)).toEqual(["check-support", "boot"]);
  expect(f.erase).toHaveBeenCalledTimes(1);
  expect(f.service.isBooted()).toBe(true);
  await f.service.shutdown();
});
test("an unsupported cold Reset leaves both the changes disk and system untouched", async () => {
  for (const deleteHome of [true, false]) {
    const f = setup(true);
    const error = await f.service.reset({ deleteHome }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnsupportedJspiError);
    expect(f.posts).toEqual([{ t: "check-support" }]);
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
