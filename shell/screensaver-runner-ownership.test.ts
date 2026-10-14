import { beforeEach, expect, mock, test } from "bun:test";
import type { KeyboardBroker } from "../sdk/platform/keyboard.ts";

const fixture = process.env.SCREENSAVER_RUNNER_OWNERSHIP_FIXTURE === "1";

if (!fixture) {
  test("screensaver setup ownership fixtures pass without leaking module mocks", async () => {
    const child = Bun.spawn(
      [process.execPath, "test", "shell/screensaver-runner-ownership.test.ts"],
      {
        cwd: new URL("..", import.meta.url).pathname,
        env: { ...process.env, SCREENSAVER_RUNNER_OWNERSHIP_FIXTURE: "1" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    if (exitCode !== 0) {
      throw new Error(`screensaver ownership fixture failed\n${stdout}\n${stderr}`);
    }
    expect(`${stdout}\n${stderr}`).toContain("9 pass");
  });
} else {
  const calls: string[] = [];
  let failStage: "menus" | "shell" | "property" | null = null;
  let stopFailure: unknown = null;
  let replaceDuringMenus = false;
  let replaceOnActiveFalse = false;
  let replacementRun: Promise<void> | null = null;
  let pendingStart: { reject(error: unknown): void } | null = null;

  mock.module("../sdk/system/environment/internal/ui-environment.ts", () => ({
    desktopEnvironment: () => ({
      mount: () => {
        calls.push("mount-backdrop");
        return { dispose: () => void calls.push("dispose-backdrop") };
      },
    }),
  }));
  mock.module("../sdk/system/apps.ts", () => ({
    currentVisualId: () => null,
    openApp: async () => {},
    startApp: (id: string) => {
      calls.push(`start-app:${id}`);
      if (id !== "pending-original") return Promise.resolve();
      return new Promise<void>((_resolve, reject) => {
        pendingStart = { reject };
      });
    },
    stopApp: (id: string) => {
      calls.push(`stop-app:${id}`);
      if (stopFailure) throw stopFailure;
    },
  }));
  mock.module("../sdk/system/bus.ts", () => ({
    property: () => ({
      get: () => false,
      on: () => () => {},
      set: (value: boolean) => {
        calls.push(`active:${value}`);
        if (value && failStage === "property") throw new Error("active property failed");
        if (!value && replaceOnActiveFalse) {
          replaceOnActiveFalse = false;
          failStage = null;
          replacementRun = runner.runSaver("rollback-replacement", {
            keyboard: keyboard("rollback-replacement"),
          });
        }
      },
    }),
  }));
  mock.module("../sdk/gui/desktop.ts", () => ({
    ScreensaverBackdrop: class {
      showing(on: boolean) {
        calls.push(`backdrop:${on ? "shown" : "hidden"}`);
        return this;
      }
    },
  }));
  mock.module("../sdk/gui/menu.ts", () => ({
    closeAllMenus: () => {
      calls.push("close-menus");
      if (replaceDuringMenus) {
        replaceDuringMenus = false;
        replacementRun = runner.runSaver("replacement", {
          keyboard: keyboard("replacement"),
        });
      }
      if (failStage === "menus") throw new Error("menus failed");
    },
  }));
  mock.module("../sdk/platform/input.ts", () => ({
    onContextMenuShield: () => {
      calls.push("context-shield");
      return () => void calls.push("context-off");
    },
    onScreensaverPointerActivity: () => {
      calls.push("pointer-on");
      return () => void calls.push("pointer-off");
    },
  }));
  mock.module("../sdk/gui/internal/focus-restore.ts", () => ({
    captureFocus: () => {
      calls.push("capture-focus");
      return { token: true };
    },
    restoreFocus: () => void calls.push("restore-focus"),
  }));
  mock.module("../sdk/platform/shell-state.ts", () => ({
    requestStartMenuClose: () => void calls.push("close-start"),
    setSaverShellState: (active: boolean) => {
      calls.push(`shell:${active}`);
      if (active && failStage === "shell") throw new Error("shell failed");
    },
  }));

  const runner = await import("./screensaver-runner.ts");

  function keyboard(name: string): KeyboardBroker {
    return () => {
      calls.push(`keyboard-on:${name}`);
      return () => void calls.push(`keyboard-off:${name}`);
    };
  }

  beforeEach(() => {
    calls.length = 0;
    failStage = null;
    stopFailure = null;
    replaceDuringMenus = false;
    replaceOnActiveFalse = false;
    replacementRun = null;
    pendingStart = null;
  });

  test("rejected menu setup releases only its acquired shield and never publishes active state", async () => {
    failStage = "menus";
    await expect(runner.runSaver("matrix", { keyboard: keyboard("menus") })).rejects.toThrow(
      "menus failed",
    );

    expect(runner.isSaverActive()).toBe(false);
    expect(calls).toEqual(["keyboard-on:menus", "close-menus", "keyboard-off:menus"]);
  });

  test("throwing takeover setup rolls back exact focus and keyboard ownership", async () => {
    failStage = "shell";
    await expect(runner.runSaver("matrix", { keyboard: keyboard("shell") })).rejects.toThrow(
      "shell failed",
    );

    expect(runner.isSaverActive()).toBe(false);
    expect(calls).toEqual([
      "keyboard-on:shell",
      "close-menus",
      "close-start",
      "capture-focus",
      "context-shield",
      "mount-backdrop",
      "backdrop:shown",
      "shell:true",
      "backdrop:hidden",
      "shell:false",
      "restore-focus",
      "keyboard-off:shell",
    ]);
  });

  test("a mutate-then-throw active publication is compensated by its exact owner", async () => {
    failStage = "property";

    await expect(
      runner.runSaver("mutating-property", { keyboard: keyboard("property") }),
    ).rejects.toThrow("active property failed");

    expect(runner.isSaverActive()).toBe(false);
    expect(calls).toContain("active:true");
    expect(calls).toContain("active:false");
    expect(calls).toContain("shell:false");
    // The backdrop follows the shell state: shown, then hidden on rollback.
    expect(calls.lastIndexOf("backdrop:hidden")).toBeGreaterThan(calls.indexOf("backdrop:shown"));
    expect(calls.at(-1)).toBe("keyboard-off:property");
  });

  test("rollback publication may start a replacement without stale global compensation", async () => {
    failStage = "property";
    replaceOnActiveFalse = true;

    await expect(
      runner.runSaver("rollback-original", {
        keyboard: keyboard("rollback-original"),
      }),
    ).rejects.toThrow("active property failed");
    await replacementRun;

    expect(runner.isSaverActive()).toBe(true);
    expect(calls.lastIndexOf("active:true")).toBeGreaterThan(calls.lastIndexOf("active:false"));
    expect(calls.lastIndexOf("shell:true")).toBeGreaterThan(calls.lastIndexOf("shell:false"));
    expect(calls.lastIndexOf("backdrop:shown")).toBeGreaterThan(
      calls.lastIndexOf("backdrop:hidden"),
    );
    expect(calls).not.toContain("keyboard-off:rollback-replacement");
    runner.stopSaver();
  });

  test("an old start rejection cannot stop its active replacement", async () => {
    const originalRun = runner.runSaver("pending-original", {
      keyboard: keyboard("pending-original"),
    });
    for (let attempt = 0; attempt < 10 && !pendingStart; attempt++) await Promise.resolve();
    expect(pendingStart).not.toBeNull();

    runner.stopSaver();
    await runner.runSaver("start-replacement", {
      keyboard: keyboard("start-replacement"),
    });
    const replacementStopCount = calls.filter(
      (call) => call === "stop-app:start-replacement",
    ).length;
    const logged: unknown[][] = [];
    const previousError = console.error;
    console.error = (...values: unknown[]) => void logged.push(values);
    try {
      pendingStart!.reject(new Error("old start failed"));
      await originalRun;
    } finally {
      console.error = previousError;
    }

    expect(runner.isSaverActive()).toBe(true);
    expect(logged).toHaveLength(1);
    expect(logged[0]![2]).toBeInstanceOf(Error);
    expect((logged[0]![2] as Error).message).toBe("old start failed");
    expect(calls.filter((call) => call === "stop-app:start-replacement").length).toBe(
      replacementStopCount,
    );
    runner.stopSaver();
  });

  test("a menu callback replacement supersedes setup without stale rollback", async () => {
    replaceDuringMenus = true;

    await runner.runSaver("original", { keyboard: keyboard("original") });
    await replacementRun;

    expect(runner.isSaverActive()).toBe(true);
    expect(calls).toContain("keyboard-off:original");
    expect(calls).not.toContain("keyboard-off:replacement");
    expect(calls.filter((call) => call.startsWith("start-app:"))).toEqual([
      "start-app:replacement",
    ]);
  });
  test("terminal disposal releases backdrop and guards, suppresses callbacks, and permits a fresh session", async () => {
    runner.disposeScreensaverRunner();
    calls.length = 0;
    await runner.runSaver("session-one", {
      keyboard: keyboard("session-one"),
      onDismiss: () => calls.push("unexpected-dismiss"),
    });
    runner.disposeScreensaverRunner();
    expect(runner.isSaverActive()).toBe(false);
    expect(runner.isInputShielded()).toBe(false);
    expect(calls).toContain("dispose-backdrop");
    expect(calls).toContain("context-off");
    expect(calls).toContain("pointer-off");
    expect(calls).toContain("keyboard-off:session-one");
    expect(calls).not.toContain("unexpected-dismiss");
    const count = calls.length;
    runner.disposeScreensaverRunner();
    expect(calls).toHaveLength(count);
    await runner.runSaver("session-two", { keyboard: keyboard("session-two") });
    expect(runner.isSaverActive()).toBe(true);
    expect(calls.filter((call) => call === "mount-backdrop")).toHaveLength(2);
    runner.disposeScreensaverRunner();
  });

  test("disposal during menu setup prevents late takeover", async () => {
    const pending = runner.runSaver("cancelled-setup", {
      keyboard: keyboard("cancelled"),
    });
    runner.disposeScreensaverRunner();
    await pending;
    expect(runner.isSaverActive()).toBe(false);
    expect(runner.isInputShielded()).toBe(false);
    expect(calls).not.toContain("start-app:cancelled-setup");
  });
  test("terminal disposal attempts all owners when the visual stop fails", async () => {
    await runner.runSaver("failing-stop", { keyboard: keyboard("failing-stop") });
    stopFailure = new Error("stop failed");
    expect(() => runner.disposeScreensaverRunner()).toThrow("Screensaver disposal failed");
    expect(runner.isSaverActive()).toBe(false);
    expect(runner.isInputShielded()).toBe(false);
    for (const call of [
      "shell:false",
      "active:false",
      "pointer-off",
      "context-off",
      "dispose-backdrop",
      "keyboard-off:failing-stop",
    ])
      expect(calls).toContain(call);
  });
}
