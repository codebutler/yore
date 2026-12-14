import { required as requireFixture } from "../../../std/testing/required.ts";
// The Customize Toolbar sheet through the real dialog and the desktop's key
// stack: Enter in the well appends instead of pressing Done, and the sheet's
// window model is released when it closes.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { Command } from "../../../gui/commands.ts";
import type { ToolbarCustomizerModel } from "../../../gui/internal/widgets/toolbar-customizer.ts";
import { signal } from "../../../std/signal.ts";
import type { ToolbarEntry } from "../../../gui/toolbar-item.ts";
import { Box, Window } from "../../../gui/toolkit.ts";
import { recordingWindowEnvironment } from "../../../gui/test-environment.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import type { KeyInput } from "../../../platform/keyboard.ts";
import type { WidgetId } from "../../../platform/renderer/types.ts";
import type { RecordingRenderer } from "../../../gui/widget-kernel.ts";
import { installDesktopEnvironment } from "../../environment/internal/ui-environment.ts";
import { bindAppRuntime } from "../../apps.ts";
import type { AppRuntime } from "../../apps/internal/app-runtime.ts";
import { bindWindowMounts } from "../mount.ts";
import { customizeToolbar } from "../toolbar.ts";
import { createDesktopWindowMounts, type BrowserWindowMounts } from "./browser-window-mounts.ts";
import { createMountedWindowHost } from "./mounted-window-host.ts";
import { memoryWidgetState } from "../../../gui/internal/host-services.ts";
import { bindDesktopWindowSystem } from "./desktop-window-binding.ts";
import { DesktopWindowSystem } from "./desktop-window-system.ts";
import { environmentRootHost } from "./semantic-window-mounts.ts";
import {
  customizerWidth,
  MINIMUM_WIDTH,
  openToolbarCustomizeSheet,
} from "./toolbar-customize-sheet.ts";

let releaseStorage: () => void;
beforeEach(() => {
  releaseStorage = bindTestStorage(new Map());
});
afterEach(() => {
  releaseStorage();
});

function enter(): KeyInput {
  return {
    kind: "down",
    key: "Enter",
    code: "Enter",
    keyCode: 13,
    location: 0,
    repeat: false,
    shift: false,
    alt: false,
    ctrl: false,
    meta: false,
    inText: false,
    composing: false,
    preventDefault() {},
    stopPropagation() {},
    consume() {},
  };
}

/** Lets the dialog mount (async) and runs the frame that focuses its body. */
async function settle(scheduler: { flush(): void }) {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    scheduler.flush();
  }
}

/** The renderer reports focus to the tree that holds the widget (the dialog's). */
function focus(renderer: RecordingRenderer, id: WidgetId, focused: boolean) {
  for (const tree of renderer.mounts) renderer.emit({ type: "focus", id, focused }, tree);
}

async function desktop() {
  const host = recordingWindowEnvironment(1024, 720, {
    host: { windows: createMountedWindowHost(), widgetState: memoryWidgetState() },
  });
  const system = new DesktopWindowSystem(host.scheduler, {
    windowsChanged() {},
    windowOpened() {},
    windowClosing() {},
    windowClosed() {},
  });
  const releaseEnvironment = installDesktopEnvironment(host.environment);
  const releaseSystem = bindDesktopWindowSystem(system);
  const releaseApps = bindAppRuntime({
    APPS: {},
    captureProcessScope: () => null,
  } as unknown as AppRuntime);
  const mounts: BrowserWindowMounts = createDesktopWindowMounts({
    environment: host.environment,
    windowSystem: system,
    geometry: { load: () => null, save() {} },
    root: environmentRootHost(host.environment),
  });
  const releaseMounts = bindWindowMounts(mounts);
  const parent: Window = await mounts.mountWindow(
    { app: "probe", title: "Notes", body: new Box() },
    null,
  );
  system.bringToFront(parent);
  return {
    host,
    parent,
    dispose() {
      releaseMounts();
      mounts.dispose();
      system.dispose();
      releaseSystem();
      releaseApps();
      releaseEnvironment();
      host.environment.dispose();
    },
  };
}

test("Enter in the well appends the item instead of pressing Done", async () => {
  const d = await desktop();
  try {
    d.parent.addCommand(new Command("bold", "Bold").icon("format-bold"));
    d.parent.addCommand(new Command("copy", "Copy").icon("copy"));
    d.parent.toolbar(["bold"], { id: "main" });
    const sheet = requireFixture(
      await openToolbarCustomizeSheet(d.parent),
      "toolbar-customize-sheet.test.ts:117: expected (await openToolbarCustomizeSheet(d.parent))",
    );
    const { customizer } = sheet;
    let closed = false;
    void sheet.closed.then(() => (closed = true));
    // The sheet's own focus lands on the well.
    await settle(d.host.scheduler);
    const sheetMount = requireFixture(
      d.host.renderer.mounts.find(
        (m) =>
          m.root.kind === "application-window" && m.root.id !== d.host.renderer.mounts[0]?.root.id,
      ),
      "expected sheet mount",
    );
    const sheetInputs = sheetMount.inputs;
    sheetInputs.observeFocus({ id: customizer.well.id, focused: true });
    focus(d.host.renderer, customizer.well.id, true);
    expect(customizer.wellFocused()).toBe(true);

    customizer.selectWell("copy");
    sheetInputs.key(enter());
    await Promise.resolve();
    expect(d.parent.toolbarEntries()).toEqual(["bold", "copy"]);
    expect(closed).toBe(false);

    // Off the well, Enter is the dialog's again: Done.
    sheetInputs.observeFocus({ id: customizer.well.id, focused: false });
    focus(d.host.renderer, customizer.well.id, false);
    sheetInputs.key(enter());
    await sheet.closed;
    expect(closed).toBe(true);
    expect(d.parent.toolbarEntries()).toEqual(["bold", "copy"]);
  } finally {
    d.dispose();
  }
});

test("closing the sheet releases the window model it was reading", async () => {
  const d = await desktop();
  try {
    let reads = 0;
    class Counted extends Command {
      override getLabel(): string {
        reads++;
        return super.getLabel();
      }
    }
    d.parent.addCommand(new Counted("bold", "Bold"));
    d.parent.toolbar(["bold"], { id: "main" });
    const sheet = requireFixture(
      await openToolbarCustomizeSheet(d.parent),
      "toolbar-customize-sheet.test.ts:155: expected (await openToolbarCustomizeSheet(d.parent))",
    );
    const before = reads;
    expect(before).toBeGreaterThan(0);
    d.parent.addCommand(new Command("copy", "Copy"));
    expect(reads).toBeGreaterThan(before);
    sheet.customizer.dispose();
    const after = reads;
    d.parent.addCommand(new Command("paste", "Paste"));
    expect(reads).toBe(after);
  } finally {
    d.dispose();
  }
});

test("a sheet over a model arranges the model, not the window's own toolbar", async () => {
  const d = await desktop();
  try {
    d.parent.addCommand(new Command("bold", "Bold"));
    d.parent.toolbar(["bold"], { id: "main" });
    const entries = signal<readonly ToolbarEntry[]>(["open"]);
    const asked: unknown[] = [];
    const model: ToolbarCustomizerModel = {
      items: signal([
        { id: "open", label: "Open", icon: "folder", group: "File" },
        { id: "save", label: "Save", icon: "save", group: "File" },
      ]),
      entries,
      labels: signal("icons" as const),
      defaults: { entries: [], labels: "icons" },
      onChange(change) {
        asked.push(change);
        if (change.entries) entries.set(change.entries);
      },
    };
    const sheet = requireFixture(
      await openToolbarCustomizeSheet(d.parent, model),
      "toolbar-customize-sheet.test.ts:189: expected (await openToolbarCustomizeSheet(d.parent, model))",
    );
    // The same sheet for the same model object, a different one for the window's own.
    expect(await openToolbarCustomizeSheet(d.parent, model)).toBe(sheet);
    const own = requireFixture(
      await openToolbarCustomizeSheet(d.parent),
      "toolbar-customize-sheet.test.ts:192: expected (await openToolbarCustomizeSheet(d.parent))",
    );
    expect(own).not.toBe(sheet);
    sheet.customizer.selectWell("save");
    sheet.customizer.addSelectedWell();
    expect(asked).toEqual([{ entries: ["open", "save"] }]);
    expect(entries.get()).toEqual(["open", "save"]);
    // The window's own toolbar is untouched.
    expect(d.parent.toolbarEntries()).toEqual(["bold"]);
    sheet.customizer.reset();
    expect(entries.get()).toEqual([]);
  } finally {
    d.dispose();
  }
});

test("customizeToolbar resolves when its sheet closes with Done", async () => {
  const d = await desktop();
  try {
    const model: ToolbarCustomizerModel = {
      items: signal([]),
      entries: signal<readonly ToolbarEntry[]>([]),
      labels: signal("icons" as const),
      defaults: { entries: [], labels: "icons" },
      onChange() {},
    };
    let closed = false;
    const done = customizeToolbar(d.parent, model).then(() => (closed = true));
    await settle(d.host.scheduler);
    expect(closed).toBe(false);
    const sheetInputs = requireFixture(
      d.host.renderer.mounts.find(
        (m) =>
          m.root.kind === "application-window" && m.root.id !== d.host.renderer.mounts[0]?.root.id,
      ),
      "expected sheet mount",
    ).inputs;
    sheetInputs.key(enter());
    await done;
    expect(closed).toBe(true);
  } finally {
    d.dispose();
  }
});

test("the sheet narrows to its window, down to a minimum", async () => {
  expect(customizerWidth(1024, 34)).toBe(480);
  expect(customizerWidth(480, 34)).toBe(446);
  expect(customizerWidth(300, 34)).toBe(MINIMUM_WIDTH);

  const d = await desktop();
  try {
    d.parent.addCommand(new Command("bold", "Bold"));
    d.parent.toolbar(["bold"], { id: "main" });
    d.parent.setGeometry({ width: 480 });
    const sheet = requireFixture(
      await openToolbarCustomizeSheet(d.parent),
      "toolbar-customize-sheet.test.ts:239: expected (await openToolbarCustomizeSheet(d.parent))",
    );
    const { customizer } = sheet;
    await settle(d.host.scheduler);
    // The sheet's frame is the customizer and 34px of chrome around it.
    let dialog = customizer.parent;
    while (dialog && !(dialog instanceof Window)) dialog = dialog.parent;
    (dialog as Window).setGeometry({ width: 514 });
    for (const tree of d.host.renderer.mounts)
      d.host.renderer.emit({ type: "resize", id: customizer.id, width: 480, height: 300 }, tree);
    expect(customizer.state.layout.width).toEqual({ unit: "px", value: 446 });
    // The frame follows the narrower body; the next resize changes nothing.
    (dialog as Window).setGeometry({ width: 480 });
    for (const tree of d.host.renderer.mounts)
      d.host.renderer.emit({ type: "resize", id: customizer.id, width: 446, height: 320 }, tree);
    expect(customizer.state.layout.width).toEqual({ unit: "px", value: 446 });
  } finally {
    d.dispose();
  }
});

test("a resize before the frame has followed its body leaves the width alone", async () => {
  const d = await desktop();
  try {
    d.parent.addCommand(new Command("bold", "Bold"));
    d.parent.toolbar(["bold"], { id: "main" });
    d.parent.setGeometry({ width: 480 });
    const { customizer } = requireFixture(
      await openToolbarCustomizeSheet(d.parent),
      "toolbar-customize-sheet.test.ts:265: expected (await openToolbarCustomizeSheet(d.parent))",
    );
    await settle(d.host.scheduler);
    let dialog = customizer.parent;
    while (dialog && !(dialog instanceof Window)) dialog = dialog.parent;
    const resize = (width: number) => {
      for (const tree of d.host.renderer.mounts)
        d.host.renderer.emit({ type: "resize", id: customizer.id, width, height: 300 }, tree);
    };
    // The frame still reads no wider than the body: no chrome to measure yet.
    (dialog as Window).setGeometry({ width: 480 });
    resize(480);
    expect(customizer.state.layout.width).toEqual({ unit: "px", value: 480 });
    // Once the frame has followed, the chrome is measured and the sheet narrows.
    (dialog as Window).setGeometry({ width: 514 });
    resize(480);
    expect(customizer.state.layout.width).toEqual({ unit: "px", value: 446 });
  } finally {
    d.dispose();
  }
});
