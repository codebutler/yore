import { expect, spyOn, test } from "bun:test";
import * as files from "../../sdk/system/files.ts";
import * as dialogs from "../../sdk/system/dialog.ts";
import { create } from "./index.ts";

test("Wine preserves legacy imported filename coercion, fallback order, and receiver", async () => {
  const unreadable = new Error("fixture file is not readable");
  const read = spyOn(files, "readBlob").mockRejectedValue(unreadable);
  const alert = spyOn(dialogs, "alertDialog").mockResolvedValue(undefined);
  const receiverChecks: boolean[] = [];
  const legacyName = {
    toString() {
      receiverChecks.push(this === legacyName);
      return "legacy.exe";
    },
  };
  const app = create();
  try {
    for (const entry of [
      { path: "/Home/file.exe", origName: legacyName, name: "fallback.exe" },
      { path: "/Home/file.exe", origName: null, name: "fallback.exe" },
      { path: "/Home/file.exe", origName: 0, name: 7 },
      { path: "/Home/file.exe", origName: false, name: "" },
      { path: "/Home/file.exe" },
    ])
      await app.openFile(entry);
    expect(alert.mock.calls.map(([message]) => message)).toEqual([
      "Can’t read “legacy.exe”.",
      "Can’t read “fallback.exe”.",
      "Can’t read “7”.",
      "Can’t read “app.exe”.",
      "Can’t read “app.exe”.",
    ]);
    expect(receiverChecks).toEqual([true]);
    expect(read).toHaveBeenCalledTimes(5);
    await app.onQuit();
  } finally {
    read.mockRestore();
    alert.mockRestore();
  }
});

test("Wine preserves a legacy filename coercion failure before filesystem access", async () => {
  const failure = { filename: "coercion failure" };
  const read = spyOn(files, "readBlob").mockRejectedValue(new Error("must not read"));
  const alert = spyOn(dialogs, "alertDialog").mockResolvedValue(undefined);
  const app = create();
  try {
    const name = {
      toString(): string {
        // This oracle deliberately throws a non-Error identity from native coercion.
        // oxlint-disable-next-line typescript/only-throw-error
        throw failure;
      },
    };
    expect(
      await app
        .openFile({ path: "/Home/file.exe", origName: name })
        .catch((error: unknown) => error),
    ).toBe(failure);
    expect(read).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
    await app.onQuit();
  } finally {
    read.mockRestore();
    alert.mockRestore();
  }
});

import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import * as toolkitWindows from "../../sdk/system/windows/toolkit-app.ts";
import * as windows from "../../sdk/system/windows.ts";
import * as gate from "./may-start.ts";
import * as drivers from "./wine-worker-shell.ts";
import * as settings from "./settings.ts";
import type { WineCallbacks, WineDriver } from "./wine-common.ts";
import { required } from "../../sdk/std/testing/required.ts";

for (const shutdownAlreadySettled of [false, true])
  test(`Wine failure keeps teardown/destroy/alert order and joins original completions (shutdown settled: ${String(shutdownAlreadySettled)})`, async () => {
    const shutdown = Promise.withResolvers<undefined>();
    const notice = Promise.withResolvers<undefined>();
    const failure = { shutdown: "original failure" };
    const calls: string[] = [];
    const host = recordingEnvironment();
    const window = new Window({ frame: { name: "wine-failure-fixture" } });
    host.environment.mount(window);
    let callbacks: WineCallbacks | undefined;
    const driver: WineDriver = {
      boot: async () => {},
      requestClose: () => false,
      isRunning: () => true,
      teardown() {
        calls.push("teardown");
        return shutdown.promise;
      },
    };
    const mount: typeof toolkitWindows.mountToolkitInstanceWindow = (_options, build) =>
      Promise.resolve({
        win: window,
        value: build(window),
      });
    const pe = new Uint8Array(0x100);
    pe[0] = 0x4d;
    pe[1] = 0x5a;
    pe[0x3c] = 0x80;
    pe[0x80] = 0x50;
    pe[0x81] = 0x45;
    const mocks = [
      spyOn(files, "readBlob").mockResolvedValue(new Blob([pe])),
      spyOn(gate, "mayStart").mockResolvedValue({
        access: "own",

        dir: "/Home",
        siblings: [],
      }),
      spyOn(files, "isWritablePath").mockReturnValue(false),
      spyOn(settings, "wineDecorations").mockReturnValue("managed"),
      spyOn(toolkitWindows, "mountToolkitInstanceWindow").mockImplementation(mount),
      spyOn(windows, "showWindowGroup").mockImplementation(() => {}),
      spyOn(windows, "destroyWindowGroup").mockImplementation((target) => {
        expect(target).toBe(window);
        calls.push("destroy");
      }),
      spyOn(drivers, "createWineWorkerDriver").mockImplementation((_surface, handlers) => {
        callbacks = handlers;
        return driver;
      }),
      spyOn(dialogs, "alertDialog").mockImplementation((message) => {
        expect(message).toBe("fixture failed");
        calls.push("alert");
        return notice.promise;
      }),
    ];
    const app = create();
    try {
      await app.openFile({ path: "/Home/fixture.exe", name: "fixture.exe" });
      required(
        required(callbacks, "driver callbacks").onFailed,
        "driver failure callback",
      )("fixture failed");
      expect(calls).toEqual(["teardown", "destroy", "alert"]);
      if (shutdownAlreadySettled) {
        shutdown.reject(failure);
        await Promise.resolve();
        await Promise.resolve();
      }
      let settled = false;
      const quit = app.onQuit().then(
        () => {
          settled = true;
        },
        (error: unknown) => {
          settled = true;
          return error;
        },
      );
      await Promise.resolve();
      expect(settled).toBe(false);
      shutdown.reject(failure);
      notice.resolve(undefined);
      expect(await quit).toBe(failure);
    } finally {
      shutdown.resolve(undefined);
      notice.resolve(undefined);
      for (const mock of mocks) mock.mockRestore();
      window.dispose();
      host.environment.dispose();
    }
  });
