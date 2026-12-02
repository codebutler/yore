import { expect, test } from "bun:test";
import type { LinuxEngineChoice } from "./mode.ts";
import { selectLinuxService, type LinuxKernelService } from "./service.ts";

function fixture(boot?: () => Promise<void>) {
  let choice: LinuxEngineChoice = "debian";
  const events: string[] = [];
  const service = selectLinuxService(
    () => choice,
    (engine): LinuxKernelService => {
      const record = (action: string) => {
        events.push(engine + " " + action);
        return Promise.resolve();
      };
      return {
        ensureBooted: boot ?? (() => record("boot")),
        openConsole: () => Promise.reject(new Error("unused")),
        shutdown: async () => {
          await record("shutdown");
          await record("stopped");
        },
        reset: ({ deleteHome }) => record(String(deleteHome)),
        rollback:
          engine === "debian"
            ? undefined
            : async () => {
                await record("rollback");
                return { generation: 7 };
              },
        isBooted: () => false,
        isStarting: () => false,
        hasFreeConsole: () => true,
        onActivity: () => () => {},
        flushCachedDiskOnPageHide() {},
        applicationsDir: () => engine + "/applications",
        launchGuestApp: (cmd) => record(cmd),
      };
    },
  );
  return {
    service,
    events,
    switchEngine() {
      choice = "mmu";
    },
  };
}

test("routes to the chosen engine", async () => {
  const f = fixture();
  await f.service.ensureBooted();
  expect(f.events).toEqual(["debian boot"]);
});
test("reads the selected engine's applications directory without booting", () => {
  const f = fixture();
  expect(f.service.applicationsDir()).toBe("debian/applications");
  f.switchEngine();
  expect(f.service.applicationsDir()).toBe("mmu/applications");
  expect(f.events).toEqual([]);
});
test("switching engine shuts down the live one before booting the other", async () => {
  const f = fixture();
  await f.service.ensureBooted();
  f.switchEngine();
  await f.service.ensureBooted();
  expect(f.events).toEqual(["debian boot", "debian shutdown", "debian stopped", "mmu boot"]);
});
test("rollback is undefined when the inner service lacks it", async () => {
  const f = fixture();
  expect(f.service.rollback).toBeUndefined();
  f.switchEngine();
  expect(await f.service.rollback?.()).toEqual({ generation: 7 });
  expect(f.events).toContain("mmu rollback");
});
test("reset passes deleteHome through", async () => {
  const f = fixture();
  await f.service.reset({ deleteHome: true });
  await f.service.reset({ deleteHome: false });
  expect(f.events).toEqual(["debian true", "debian false"]);
});

test("shutdown and reset resolve while the live engine is stuck booting", async () => {
  const f = fixture(() => new Promise<void>(() => {}));
  void f.service.ensureBooted();
  await f.service.shutdown();
  await f.service.reset({ deleteHome: false });
  expect(f.events).toEqual(["debian shutdown", "debian stopped", "debian false"]);
});
