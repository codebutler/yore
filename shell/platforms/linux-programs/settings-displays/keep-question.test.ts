import { expect, test } from "bun:test";
import { Button, Window, type Widget } from "../../../../sdk/gui/toolkit.ts";
import { recordingWindowEnvironment } from "../../../../sdk/gui/test-environment.ts";
import { memoryWidgetState } from "../../../../sdk/gui/internal/host-services.ts";
import { bindAppRuntime } from "../../../../sdk/system/apps.ts";
import type { AppRuntime } from "../../../../sdk/system/apps/internal/app-runtime.ts";
import { installDesktopEnvironment } from "../../../../sdk/system/environment/internal/ui-environment.ts";
import { bindWindowMounts } from "../../../../sdk/system/windows/mount.ts";
import { createDesktopWindowMounts } from "../../../../sdk/system/windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../../../sdk/system/windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../../../../sdk/system/windows/internal/desktop-window-system.ts";
import { createMountedWindowHost } from "../../../../sdk/system/windows/internal/mounted-window-host.ts";
import { environmentRootHost } from "../../../../sdk/system/windows/internal/semantic-window-mounts.ts";
import { askToKeep } from "./keep-question.ts";

const buttons = (node: Widget): Button[] => [
  ...(node instanceof Button ? [node] : []),
  ...node.childNodes.flatMap((child) => buttons(child as Widget)),
];

/** Asks in a window of the real window system, and answers. */
async function asked(answer: (question: Window, focused: string) => void): Promise<boolean> {
  const host = recordingWindowEnvironment(1024, 720, {
    host: { windows: createMountedWindowHost(), widgetState: memoryWidgetState() },
  });
  const system = new DesktopWindowSystem(host.scheduler, {
    windowsChanged() {},
    windowOpened() {},
    windowClosing() {},
    windowClosed() {},
  });
  const mounts = createDesktopWindowMounts({
    environment: host.environment,
    windowSystem: system,
    geometry: { load: () => null, save() {} },
    root: environmentRootHost(host.environment),
  });
  const seen: Window[] = [];
  const releases = [
    installDesktopEnvironment(host.environment),
    bindDesktopWindowSystem(system),
    bindAppRuntime({ APPS: {}, captureProcessScope: () => null } as unknown as AppRuntime),
    bindWindowMounts({
      ...mounts,
      async mountExistingWindow(existing, manifest, scope) {
        const win = await mounts.mountExistingWindow(existing, manifest, scope);
        seen.push(win);
        return win;
      },
    }),
  ];
  try {
    const parent = new Window({ frame: { name: "Displays", width: 300, height: 200 } });
    await parent.show(null, undefined, undefined, undefined, host.environment);
    const kept = askToKeep(parent, new AbortController().signal);
    for (let i = 0; i < 500 && (seen.at(-1) ?? parent) === parent; i++) await Bun.sleep(10);
    const question = seen.at(-1);
    if (!question || question === parent) throw new Error("Nothing was asked");
    answer(question);
    return await kept;
  } finally {
    mounts.dispose();
    system.dispose();
    for (const release of releases.reverse()) release();
    host.environment.dispose();
  }
}

test("Enter and Escape go back, for whoever sees nothing", async () => {
  const back = await asked((question) => {
    const defaults = buttons(question).filter((each) => each.isDefaultButton());
    expect(defaults.map((each) => each.getText())).toEqual(["Go Back"]);
    expect(question.pressWindowAction("default")).toBe(true);
  });
  expect(back).toBe(false);
  // Escape closes a dialog that has no Cancel.
  expect(await asked((question) => void question.close())).toBe(false);
});

test("Keep is a button to go to", async () => {
  const kept = await asked((question) => {
    const keep = buttons(question).find((each) => each.getText() === "Keep");
    keep?.activate();
  });
  expect(kept).toBe(true);
});
