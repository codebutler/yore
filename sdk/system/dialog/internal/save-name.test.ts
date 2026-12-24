// A name no disk can hold, in the picker's Save As field: the dialog says so
// and stays, instead of closing as if the file were saved.
import { expect, test } from "bun:test";
import { memoryWidgetState } from "../../../gui/internal/host-services.ts";
import { recordingWindowEnvironment } from "../../../gui/test-environment.ts";
import { Box, Button, type Window } from "../../../gui/toolkit.ts";
import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import { bindAppRuntime } from "../../apps.ts";
import type { AppRuntime } from "../../apps/internal/app-runtime.ts";
import { installDesktopEnvironment } from "../../environment/internal/ui-environment.ts";
import { createDesktopWindowMounts } from "../../windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../../windows/internal/desktop-window-system.ts";
import { createMountedWindowHost } from "../../windows/internal/mounted-window-host.ts";
import { environmentRootHost } from "../../windows/internal/semantic-window-mounts.ts";
import { bindWindowMounts } from "../../windows/mount.ts";
import { providePickerBrowseView } from "./file-picker-browse.ts";
import { yoreFilePanelHost } from "./file-picker.ts";

const all = (node: WidgetNode): WidgetNode[] => [node, ...node.childNodes.flatMap(all)];

/** Opens Save As with `name` in the field, and has `look` at the window. */
async function saveAs(name: string, look: (win: Window) => void): Promise<string[] | null> {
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
  const reached = Promise.withResolvers<Window>();
  const releases = [
    installDesktopEnvironment(host.environment),
    bindDesktopWindowSystem(system),
    bindAppRuntime({ APPS: {}, captureProcessScope: () => null } as unknown as AppRuntime),
    bindWindowMounts({
      ...mounts,
      async mountExistingWindow(existingWindow, manifest, scope) {
        const win = await mounts.mountExistingWindow(existingWindow, manifest, scope);
        reached.resolve(win);
        return win;
      },
    }),
    providePickerBrowseView(() =>
      Promise.resolve(() => ({
        root: new Box(),
        setSelection() {},
        setFileAccept() {},
        entryType: () => undefined,
        browsedFolder: () => "/x",
        handleArrowKey: () => false,
        destroy() {},
      })),
    ),
  ];
  try {
    const answer = yoreFilePanelHost.pick({ mode: "save", startPath: "/x", defaultName: name });
    const win = await reached.promise;
    await Bun.sleep(20);
    look(win);
    // Cancel answers only when OK did not: the first answer counts.
    win.pressWindowAction("default");
    win.pressWindowAction("cancel");
    return await answer;
  } finally {
    for (const release of releases.reverse()) release();
    mounts.dispose();
    system.dispose();
    host.environment.dispose();
  }
}

const ok = (win: Window) =>
  all(win).find((node): node is Button => node instanceof Button && node.isDefaultButton());
const says = (win: Window, text: string) =>
  all(win).some((node) => node.getText() === text && node.isVisible());

test("a path in the name: the dialog says so, and Save does nothing", async () => {
  const answer = await saveAs("tmp/letter.txt", (win) => {
    expect(ok(win)?.isEnabled()).toBe(false);
    expect(says(win, "A name can’t contain “/”.")).toBe(true);
  });
  expect(answer).toBeNull();
});

test("a name that can be saved is answered with its folder", async () => {
  const answer = await saveAs("letter.txt", (win) => {
    expect(ok(win)?.isEnabled()).toBe(true);
    expect(says(win, "A name can’t contain “/”.")).toBe(false);
  });
  expect(answer).toEqual(["/x/letter.txt"]);
});
