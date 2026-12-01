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
function setup(fail = false, busy = false) {
  const posts: ToWorker[] = [];
  let emit!: (m: FromWorker) => void;
  let version: string | null = null;
  const notify = mock(() => {}),
    erase = mock(async () => {});
  const service = createUnkernelService({
    startEngine: () => ({
      ports: {} as EnginePorts,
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
              fail
                ? { t: "error", message: "JSPI unavailable", op: "boot" }
                : { t: "booted", ms: 1 },
            );
          });
        if (m.t === "shutdown")
          queueMicrotask(() => {
            emit({ t: "exited" });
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
      lock: () => Promise.resolve(busy ? null : { release: () => Promise.resolve() }),
      persist: () => Promise.resolve(true),
      version: () => version,
      record: (v) => {
        version = v;
      },
      erase,
      notify,
    },
  });
  return {
    service,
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
