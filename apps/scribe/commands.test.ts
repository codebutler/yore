import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Box, Window } from "../../sdk/gui/toolkit.ts";
import { signal } from "../../sdk/std/signal.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { buildScribeView, type ScribeViewOpts } from "./view.ts";

function recordingWindow(renderer = new RecordingRenderer()): Window {
  const root = new Window({ frame: { name: "scribe-commands", noResize: true } });
  const mounted = root.mount(renderer, "scribe-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function opts(calls: string[] = [], over: Partial<ScribeViewOpts> = {}): ScribeViewOpts {
  const record = (name: string) => () => void calls.push(name);
  return {
    historyPanel: () => new Box(),
    onRun: record("run"),
    onStop: record("stop"),
    onResetVm: record("reset-vm"),
    onClearOutput: record("clear-output"),
    onReplSubmit() {},
    onEditorChange() {},
    onEditorUserEdit() {},
    onToggleBreakpoint() {},
    onBreakpointsMoved() {},
    onDebugResume: (action) => void calls.push(`resume:${action}`),
    onDebugPause: record("pause"),
    dataTip: () => fixturePromise(() => null),
    inspectGlobals: () => fixturePromise(() => null),
    onSaveAsDroplet: record("droplet"),
    onSave() {},
    formatOnSave: signal(false),
    setFormatOnSave: (on) => void calls.push(`format-on-save:${String(on)}`),
    ...over,
  };
}

const IDS = [
  "scribe.run",
  "scribe.stop",
  "scribe.reset-vm",
  "scribe.debug-continue",
  "scribe.debug-pause",
  "scribe.debug-step-over",
  "scribe.debug-step-into",
  "scribe.debug-step-out",
  "scribe.clear-output",
  "scribe.save-as-droplet",
];

test("Scribe declares its commands, a title list and the old toolbar as the default slot", () => {
  const win = buildScribeView(recordingWindow(), opts()).handle.root;
  const ids = win.commands().map((c) => c.id);
  for (const id of IDS) expect(ids).toContain(id);
  expect(win.getTitleCommands()).toEqual(["scribe.save-as-droplet"]);
  expect(win.toolbarEntries()).toEqual([
    "scribe.run",
    "scribe.stop",
    "scribe.reset-vm",
    "separator",
    "scribe.debug-continue",
    "scribe.debug-pause",
    "scribe.debug-step-over",
    "scribe.debug-step-into",
    "scribe.debug-step-out",
    "separator",
    "scribe.clear-output",
  ]);
});

test("labels, icons, groups and the run chord", () => {
  const win = buildScribeView(recordingWindow(), opts()).handle.root;
  const spec: Array<[string, string, string, string]> = [
    ["scribe.run", "Run", "play", "Run"],
    ["scribe.stop", "Stop", "stop", "Run"],
    ["scribe.reset-vm", "Reset VM", "reload", "Run"],
    ["scribe.debug-continue", "Continue", "next", "Debug"],
    ["scribe.debug-pause", "Pause", "pause", "Debug"],
    ["scribe.debug-step-over", "Step Over", "redo", "Debug"],
    ["scribe.debug-step-into", "Step Into", "arrow-bar-down", "Debug"],
    ["scribe.debug-step-out", "Step Out", "arrow-bar-up", "Debug"],
    ["scribe.clear-output", "Clear Output", "trash", "Run"],
    ["scribe.save-as-droplet", "Save as Droplet…", "script", "File"],
  ];
  for (const [id, label, icon, group] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "labels, icons, groups and the run chord requires win.command(id)",
    );
    expect([command.getLabel(), command.getIcon(), command.getGroup()]).toEqual([
      label,
      icon,
      group,
    ]);
  }
  expect(win.command("scribe.run")?.getShortcuts()).toEqual(["mod+r"]);
});

test("the Code rows code.* does not carry are commands too, and Format on Save toggles", () => {
  const calls: string[] = [];
  const formatOnSave = signal(false);
  const win = buildScribeView(recordingWindow(), opts(calls, { formatOnSave })).handle.root;
  for (const id of [
    "scribe.go-to-definition",
    "scribe.find-references",
    "scribe.rename-symbol",
    "scribe.next-problem",
    "scribe.previous-problem",
    "scribe.show-problems",
    "scribe.format-on-save",
  ])
    expect(win.command(id)).toBeDefined();
  // The wired editor's own commands and the window find set are there once.
  for (const id of ["code.code-actions", "code.format-document", "find.find", "find.next"])
    expect(win.commands().filter((c) => c.id === id)).toHaveLength(1);
  const format = requiredFixtureValue(
    win.command("scribe.format-on-save"),
    'the Code rows code.* does not carry are commands too, and Format on Save toggles requires win.command("scribe.format-on-save")',
  );
  // A glyph of its own, not Format Document's.
  expect(format.getIcon()).not.toBe(
    requiredFixtureValue(
      win.command("code.format-document"),
      'the Code rows code.* does not carry are commands too, and Format on Save toggles requires win.command("code.format-document")',
    ).getIcon(),
  );
  expect(format.isChecked()).toBe(false);
  formatOnSave.set(true);
  expect(format.isChecked()).toBe(true);
  format.run();
  expect(calls).toEqual(["format-on-save:false"]);
});

test("Run, Stop, Reset VM and Clear Output follow the VM state", () => {
  const { handle: view } = buildScribeView(recordingWindow(), opts());
  const win = view.root;
  const enabled = () =>
    ["scribe.run", "scribe.stop", "scribe.reset-vm", "scribe.clear-output"].map((id) =>
      requiredFixtureValue(
        win.command(id),
        "Run, Stop, Reset VM and Clear Output follow the VM state requires win.command(id)",
      ).isEnabled(),
    );
  expect(enabled()).toEqual([true, false, true, true]);
  view.setVmBusy(true);
  expect(enabled()).toEqual([false, true, false, true]);
  view.setVmBusy(false);
  expect(enabled()).toEqual([true, false, true, true]);
});

test("the debug commands follow the debugger state", () => {
  const { handle: view } = buildScribeView(recordingWindow(), opts());
  const win = view.root;
  const stepping = [
    "scribe.debug-continue",
    "scribe.debug-step-over",
    "scribe.debug-step-into",
    "scribe.debug-step-out",
  ];
  const states = (state: "idle" | "running" | "paused") => {
    view.setDebugState(state);
    return [...stepping, "scribe.debug-pause"].map((id) =>
      requiredFixtureValue(
        win.command(id),
        "the debug commands follow the debugger state requires win.command(id)",
      ).isEnabled(),
    );
  };
  expect(states("idle")).toEqual([false, false, false, false, false]);
  expect(states("running")).toEqual([false, false, false, false, true]);
  expect(states("paused")).toEqual([true, true, true, true, false]);
});

test("each command dispatches to the app", () => {
  const calls: string[] = [];
  const { handle: view } = buildScribeView(recordingWindow(), opts(calls));
  // Run, Reset VM and the rest are enabled when idle; Stop while a script runs;
  // the stepping commands while paused; Pause while running.
  const run = (ids: string[]) => {
    ids.forEach((id) =>
      requiredFixtureValue(
        view.root.command(id),
        "each command dispatches to the app requires view.root.command(id)",
      ).run(),
    );
  };
  run(["scribe.run", "scribe.reset-vm", "scribe.clear-output", "scribe.save-as-droplet"]);
  view.setVmBusy(true);
  run(["scribe.stop"]);
  view.setDebugState("running");
  run(["scribe.debug-pause"]);
  view.setDebugState("paused");
  run([
    "scribe.debug-continue",
    "scribe.debug-step-over",
    "scribe.debug-step-into",
    "scribe.debug-step-out",
  ]);
  expect(calls).toEqual([
    "run",
    "reset-vm",
    "clear-output",
    "droplet",
    "stop",
    "pause",
    "resume:continue",
    "resume:stepOver",
    "resume:stepInto",
    "resume:stepOut",
  ]);
});

function press(renderer: RecordingRenderer, id: number, key: string) {
  return renderer.emit({
    type: "key",
    id,
    kind: "down",
    key,
    code: `Key${key.toUpperCase()}`,
    modifiers: { shift: false, ctrl: true, meta: false, alt: false },
    repeat: false,
    composing: false,
  });
}

test("Ctrl/Cmd+R runs the script once", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const { handle: view } = buildScribeView(recordingWindow(renderer), opts(calls));
  press(renderer, view.editor.id, "r");
  expect(calls).toEqual(["run"]);
  // A running script greys Run out, and its chord with it.
  calls.length = 0;
  view.setVmBusy(true);
  press(renderer, view.editor.id, "r");
  expect(calls).toEqual([]);
});

test("the titlebar menu rows are gone from the document config", () => {
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  expect(source).not.toContain("extraMenuItems");
  expect(source).not.toContain("titleMenu");
  expect(source).not.toContain("installAuxiliaryTitleMenu");
  const view = readFileSync(new URL("./view.ts", import.meta.url), "utf8");
  expect(view).not.toContain("cx.action(");
  expect(view).not.toContain("codeMenuItems");
});

for (const [slot, commandId] of [
  ["onRun", "scribe.run"],
  ["onSaveAsDroplet", "scribe.save-as-droplet"],
] as const) {
  test(`${commandId} keeps the app's native async operation owned by its button`, async () => {
    const host = recordingEnvironment();
    const window = new Window({ frame: { name: "scribe-action-retirement" } });
    host.environment.mount(window);
    let fail!: (error: Error) => void;
    const pending = new Promise<void>((_resolve, reject) => {
      fail = reject;
    });
    const calls: string[] = [];
    const view = buildScribeView(
      window,
      opts([], {
        [slot]: () => {
          calls.push("started");
          return pending;
        },
      }),
    );
    const command = requiredFixtureValue(
      window.command(commandId),
      "Scribe declares the async command",
    );
    const button = command.toolButton();
    window.child(button);
    window.flush();
    try {
      host.renderer.emit({
        type: "press",
        id: button.id,
        button: 0,
        clientX: 0,
        clientY: 0,
        clickCount: 1,
        pointerType: "mouse",
        bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      });
      expect(calls).toEqual(["started"]);
      let finished = false;
      const retirement = host.environment.retirement.settled().then(
        () => {
          finished = true;
        },
        (error: unknown) => {
          finished = true;
          return error;
        },
      );
      await Promise.resolve();
      expect(finished).toBe(false);
      view.dispose();
      const error = new Error("Scribe operation failed");
      fail(error);
      expect(await retirement).toBe(error);
    } finally {
      view.dispose();
      host.environment.dispose();
    }
  });
}
