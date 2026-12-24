// The standalone run loop's end: why the app ended. A session here is a
// fake (no app, no windows): its launch (`started`) fails, or is overtaken,
// in the order a rolled-back launch reaches the loop.

import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import type { createNativeSkiaFromBindings } from "../../../sdk/platform/native/skia/objects.ts";
import { recordingNativeApp } from "../../../sdk/platform/native/window-host/recording-native-app.ts";
import { wasmYogaEngine } from "../../../sdk/platform/renderer/yoga-wasm-engine.ts";
import type { KeyValueStorage } from "../../../sdk/platform/storage-host.ts";
import type { UiEnvironment } from "../../../sdk/platform/ui-environment.ts";
import {
  AppRuntimeDisposedError,
  AppRuntimeStaleOperationError,
} from "../../../sdk/system/apps/internal/app-runtime.ts";
import type { NativeWindowPolicy } from "../../../sdk/system/windows/internal/native-window-host.ts";
import { assetService, runStandaloneApp, type StandaloneSession } from "./window.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const repository = fileURLToPath(new URL("../../../", import.meta.url));

function memory(): KeyValueStorage {
  const values = new Map<string, string>();
  return {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value);
    },
    delete: (key) => {
      values.delete(key);
    },
    clear: () => {
      values.clear();
    },
    entries: (prefix = "") => [...values].filter(([key]) => key.startsWith(prefix)),
  };
}

const policy: NativeWindowPolicy = {
  activate() {},
  deactivate() {},
  close() {},
  minimize() {},
  restore() {},
  ownerOf: () => null,
  acceptsPointer: () => true,
  acceptsInput: () => true,
  isLeaving: () => false,
  isInputLead: () => false,
  quit: () => Promise.resolve(true),
  open() {},
};

/** Runs the loop over a session whose launch fails with `failure` the way a
 *  rolled-back launch does: the session closes, the rollback's window
 *  disposal schedules work (which wakes the loop's idle wait at once), and
 *  only then does the failure travel back through the launch's awaits. */
function runWithLaunchFailing(failure: Error) {
  const recorded = recordingNativeApp(kit);
  const native = { kit, createApp: () => recorded.app } as unknown as ReturnType<
    typeof createNativeSkiaFromBindings
  >;
  return runStandaloneApp(
    native,
    { engine: wasmYogaEngine, threaded: false },
    async (path) => {
      const bytes = await readFile(repository + path);
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
    {
      policy,
      storage: { local: memory(), onLocalChange: () => () => {} },
      openLink() {},
      mount(environment: UiEnvironment): Promise<StandaloneSession> {
        let closed = false;
        // The launch's own depth (presentation.ts's `started` awaits the
        // owner's openApp, which awaits the runtime's).
        const rolledBack = new Promise<void>((_, reject) => {
          // A while after the loop has gone idle.
          setTimeout(() => {
            closed = true;
            environment.services.scheduler.microtask(() => {});
            reject(failure);
          }, 100);
        });
        const open = async () => {
          await rolledBack;
        };
        const openApp = async () => {
          await open();
        };
        return Promise.resolve({
          closed: () => closed,
          quit: () => closed,
          async started() {
            await openApp();
          },
          dispose() {},
        });
      },
    },
  );
}

test("a launch rolled back while the loop sleeps ends the app with its failure", async () => {
  const failure = await runWithLaunchFailing(new Error("the window could not be built")).then(
    () => "",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  expect(failure).toBe("the window could not be built");
}, 20_000);

test("a launch overtaken by the app's quit or restart is no failure", async () => {
  // The quit discarded the app while its launch ran, so the launch reports
  // itself stale; a restart (or the session's disposal) reports the runtime
  // disposed. Neither is why the app ended.
  await runWithLaunchFailing(new AppRuntimeStaleOperationError("probe"));
  await runWithLaunchFailing(new AppRuntimeDisposedError());
}, 20_000);

test("a picture's address reaches neither this computer nor a file of the app's", async () => {
  let reached = 0;
  using site = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => {
      reached += 1;
      return new Response(new Uint8Array([1, 2, 3]));
    },
  });
  const files: string[] = [];
  const assets = assetService((path) => {
    files.push(path);
    return Promise.resolve(new Uint8Array([9]).buffer);
  });
  for (const host of ["127.0.0.1", "localhost"])
    expect(await outcome(assets.read(`http://${host}:${String(site.port)}/a.png`))).toContain(
      "this computer or its network",
    );
  expect({ reached, files }).toEqual({ reached: 0, files: [] });
  const url = URL.createObjectURL(new Blob([new Uint8Array([4, 5])]));
  expect(await assets.read(url)).toEqual(new Uint8Array([4, 5]));
  URL.revokeObjectURL(url);
  expect(await assets.read("img/a.png")).toEqual(new Uint8Array([9]));
});

const outcome = (work: Promise<unknown>) =>
  work.then(
    () => "read",
    (error: unknown) => String(error),
  );
