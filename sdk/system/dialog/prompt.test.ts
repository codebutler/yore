// A prompt for a password hides what is typed, marks it secret, and answers
// with it exactly as typed.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { memoryWidgetState } from "../../gui/internal/host-services.ts";
import { isSecretWidget } from "../../gui/internal/widget-path.ts";
import { recordingWindowEnvironment } from "../../gui/test-environment.ts";
import { Button, Input, type Widget, type Window } from "../../gui/toolkit.ts";
import { required } from "../../std/testing/required.ts";
import { bindAppRuntime } from "../apps.ts";
import type { AppRuntime } from "../apps/internal/app-runtime.ts";
import { promptDialog, type PromptOptions } from "../dialog.ts";
import { installDesktopEnvironment } from "../environment/internal/ui-environment.ts";
import { createDesktopWindowMounts } from "../windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../windows/internal/desktop-window-system.ts";
import { createMountedWindowHost } from "../windows/internal/mounted-window-host.ts";
import { environmentRootHost } from "../windows/internal/semantic-window-mounts.ts";
import { bindWindowMounts } from "../windows/mount.ts";

let host: ReturnType<typeof recordingWindowEnvironment>;
let releases: (() => void)[];
let mounted: Window[];

beforeEach(() => {
  mounted = [];
  host = recordingWindowEnvironment(1024, 720, {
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
  releases = [
    installDesktopEnvironment(host.environment),
    bindDesktopWindowSystem(system),
    bindAppRuntime({ APPS: {}, captureProcessScope: () => null } as unknown as AppRuntime),
    () => {
      system.dispose();
    },
    () => {
      mounts.dispose();
    },
    bindWindowMounts({
      ...mounts,
      async mountExistingWindow(existing, manifest, scope) {
        const win = await mounts.mountExistingWindow(existing, manifest, scope);
        mounted.push(win);
        return win;
      },
    }),
  ];
});

afterEach(() => {
  for (const release of releases.reverse()) release();
  host.environment.dispose();
});

const inside = (node: Widget): Widget[] => [node, ...node.childNodes.flatMap(inside)];

/** Opens a prompt, types `typed`, and presses Open. */
async function prompted(typed: string, opts: PromptOptions) {
  const answer = promptDialog("Password for report.pdf:", { ...opts, okLabel: "Open" });
  for (let i = 0; i < 20; i++) {
    await Bun.sleep(1);
    host.scheduler.flush();
  }
  const widgets = inside(required(mounted[0], "the dialog"));
  const field = required(
    widgets.find((each): each is Input => each instanceof Input),
    "the field",
  );
  const hidden = field.isPassword();
  const secret = isSecretWidget(field);
  field.value(typed);
  required(
    widgets.find((each): each is Button => each instanceof Button && each.getText() === "Open"),
    "Open",
  ).activate();
  return { hidden, secret, answer: await answer };
}

test("a password is hidden, secret, and answered as typed", async () => {
  expect(await prompted("  two words ", { password: true })).toEqual({
    hidden: true,
    secret: true,
    answer: "  two words ",
  });
});

test("a password is never trimmed, even when trimming is asked for", async () => {
  expect((await prompted(" x ", { password: true, trim: true })).answer).toBe(" x ");
});

test("an ordinary prompt shows its text and trims it", async () => {
  expect(await prompted("  Ada ", {})).toEqual({ hidden: false, secret: false, answer: "Ada" });
});
