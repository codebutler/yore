import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";

// A desktop has one public runtime per JS process. Isolate from the tray-only
// fixture used elsewhere in the suite, just as the two production hosts are.
test("public runtime binding releases exactly its owner, including rebinding the same runtime", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--eval",
      `
    import assert from "node:assert/strict";
    import * as apps from "./sdk/system/apps.ts";
    import { createAppRuntime } from "./sdk/system/apps/internal/app-runtime.ts";
    const make = () => createAppRuntime({
      catalog: {},
      events: { processesChanged() {}, servicesChanged() {}, onWindowClosed: () => () => {} },
      scheduling: { setTimeout, clearTimeout, setInterval, clearInterval, scheduleFrame: () => () => {} },
      windows: { showHideMilliseconds: 0, close: async () => true },
      createFactoryContext: () => { throw Error("No app launch"); },
      loadDevelopmentHost: async () => { throw Error("No development host"); },
    });
    const a = make(), b = make();
    assert.throws(() => apps.listRunningProcesses(), /has not been composed/);
    const offA = apps.bindAppRuntime(a);
    assert.equal(apps.APPS, a.APPS);
    assert.throws(() => apps.bindAppRuntime(b), /already bound/);
    offA();
    assert.deepEqual(Object.keys(apps.APPS), []);
    assert.throws(() => apps.listRunningProcesses(), /has not been composed/);
    const offAgain = apps.bindAppRuntime(a);
    offA();
    assert.equal(apps.APPS, a.APPS);
    assert.deepEqual(apps.listRunningProcesses(), []);
    offAgain();
    const offB = apps.bindAppRuntime(b);
    offA(); offAgain();
    assert.equal(apps.APPS, b.APPS);
    await b.dispose();
    offB(); offB();
    assert.throws(() => apps.listRunningProcesses(), /has not been composed/);
    await a.dispose();
  `,
    ],
    { cwd: new URL("../..", import.meta.url), encoding: "utf8" },
  );
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
});
