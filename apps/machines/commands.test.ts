import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Box, Command, Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { buildMachinesView, type VmRow } from "./view.ts";
import { buildVmView } from "./vm-view.ts";

function recordingWindow(renderer: RecordingRenderer): Window {
  const root = new Window({ frame: { name: "machines-commands", noTitlebar: true } });
  const mounted = root.mount(renderer, "machines-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function manager(calls: string[]) {
  const win = recordingWindow(new RecordingRenderer());
  const view = buildMachinesView(win, {
    onNew: () => calls.push("new"),
    onSettings: () => calls.push("settings"),
    onStart: () => calls.push("start"),
    onPowerOff: () => calls.push("power-off"),
    onRemove: () => calls.push("remove"),
    onImages: () => calls.push("images"),
    onSelect() {},
    onReachToggle() {},
    onReachPorts() {},
  });
  return { win, view };
}

function vmWindow(calls: string[], renderer = new RecordingRenderer()) {
  const win = recordingWindow(renderer);
  const view = buildVmView(win, {
    onPause: () => calls.push("pause"),
    onReset: () => calls.push("reset"),
    onInsertCd() {},
    onEjectCd() {},
    onInsertToolsDisc() {},
    onPowerOff: () => calls.push("power-off"),
    onMonitorCommand() {},
  });
  return { win, view, renderer };
}

const ROW: VmRow = {
  id: "vm-1",
  name: "VM",
  backendId: "v86",
  profileId: "freedos",
  createdAt: 1,
  lastBootedAt: null,
  profile: {
    id: "freedos",
    name: "FreeDOS",
    description: "x86 guest",
    icon: "px-dosbox",
    config: { memory_size: 128 * 1024 * 1024, vga_memory_size: 8 * 1024 * 1024 },
  },
};

test("the manager declares six commands, the Images title list and an icons-and-text slot", () => {
  const calls: string[] = [];
  const { win, view } = manager(calls);
  const spec: Array<[string, string, string]> = [
    ["machines.new", "New", "plus"],
    ["machines.settings", "Settings", "toolcase"],
    ["machines.start", "Start", "play"],
    ["machines.power-off", "Power Off", "power"],
    ["machines.remove", "Remove", "trash"],
    ["machines.images", "Images", "hdd"],
  ];
  for (const [id, label, icon] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "the manager declares six commands, the Images title list and an icons-and-text slot requires win.command(id)",
    );
    expect([id, command.getLabel(), command.getIcon(), command.getShortcuts()]).toEqual([
      id,
      label,
      icon,
      [],
    ]);
  }
  for (const [id] of spec)
    expect([
      id,
      requiredFixtureValue(
        win.command(id),
        "the manager declares six commands, the Images title list and an icons-and-text slot requires win.command(id)",
      ).getGroup(),
    ]).toEqual([id, "Machines"]);
  expect(win.getTitleCommands()).toEqual(["machines.images"]);
  expect(win.toolbarEntries()).toEqual(spec.map(([id]) => id));
  expect(win.toolbarLabels()).toBe("icons-and-text");
  // Run each; Settings needs a powered-off selection first.
  view.handle.vms.set([ROW]);
  view.handle.selectedId.set(ROW.id);
  for (const [id] of spec)
    requiredFixtureValue(
      win.command(id),
      "the manager declares six commands, the Images title list and an icons-and-text slot requires win.command(id)",
    ).run();
  expect(calls).toEqual(["new", "settings", "start", "power-off", "remove", "images"]);
  view.dispose();
});

test("Settings is enabled only for a powered-off selection; the rest never follow selection", () => {
  const { win, view } = manager([]);
  const settings = requiredFixtureValue(
    win.command("machines.settings"),
    'Settings is enabled only for a powered-off selection; the rest never follow selection requires win.command("machines.settings")',
  );
  expect(settings.isEnabled()).toBe(false);
  view.handle.vms.set([ROW]);
  view.handle.selectedId.set(ROW.id);
  expect(settings.isEnabled()).toBe(true);
  view.handle.runningIds.set(new Set([ROW.id]));
  expect(settings.isEnabled()).toBe(false);
  view.handle.selectedId.set(null);
  view.handle.runningIds.set(new Set());
  expect(settings.isEnabled()).toBe(false);
  for (const id of ["machines.new", "machines.start", "machines.power-off", "machines.remove"])
    expect([
      id,
      requiredFixtureValue(
        win.command(id),
        "Settings is enabled only for a powered-off selection; the rest never follow selection requires win.command(id)",
      ).isEnabled(),
    ]).toEqual([id, true]);
  view.dispose();
});

test("the VM window slot has the pause, reset, power and Debug Console commands", () => {
  const calls: string[] = [];
  const { win, view } = vmWindow(calls);
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.toolbarEntries()).toEqual([
    "machines.vm-pause",
    "machines.vm-reset",
    "machines.vm-power-off",
    "flexible-space",
    "machines.vm-debug-console",
  ]);
  expect(win.toolbarLabels()).toBe("icons");
  const icons = ["pause", "reload", "power", "terminal"];
  expect(
    ["pause", "reset", "power-off", "debug-console"].map((n) =>
      requiredFixtureValue(
        win.command(`machines.vm-${n}`),
        "the VM window slot has the pause, reset, power and Debug Console commands requires win.command(`machines.vm-${n}`)",
      ).getIcon(),
    ),
  ).toEqual(icons);
  // One group name across the manager and the VM window.
  for (const command of win.commands().filter((c) => c.id.startsWith("machines.")))
    expect([command.id, command.getGroup()]).toEqual([command.id, "Machines"]);
  for (const n of ["pause", "reset", "power-off"])
    requiredFixtureValue(
      win.command(`machines.vm-${n}`),
      "the VM window slot has the pause, reset, power and Debug Console commands requires win.command(`machines.vm-${n}`)",
    ).run();
  expect(calls).toEqual(["pause", "reset", "power-off"]);
  view.dispose();
});

test("the Debug Console toggle is enabled from the monitor, not hidden, and checks when open", () => {
  const { win, view } = vmWindow([]);
  const debug = requiredFixtureValue(
    win.command("machines.vm-debug-console"),
    'the Debug Console toggle is enabled from the monitor, not hidden, and checks when open requires win.command("machines.vm-debug-console")',
  );
  expect(debug.isEnabled()).toBe(false);
  expect(debug.isChecked()).toBe(false);
  view.handle.hasMonitor.set(true);
  expect(debug.isEnabled()).toBe(true);
  debug.run();
  expect(debug.isChecked()).toBe(true);
  debug.run();
  expect(debug.isChecked()).toBe(false);
  view.dispose();
});

function key(
  renderer: RecordingRenderer,
  id: number,
  name: string,
  mods: Partial<Record<"ctrl" | "shift", boolean>> = {},
) {
  renderer.emit({
    type: "key",
    id,
    kind: "down",
    inText: false,
    key: name,
    code: name.length === 1 ? `Key${name.toUpperCase()}` : name,
    modifiers: { shift: false, ctrl: false, meta: false, alt: false, ...mods },
    repeat: false,
    composing: false,
  });
}

test("the VM window's commands carry no chord: every key belongs to the guest", () => {
  const { win, view } = vmWindow([]);
  for (const command of win.commands().filter((c) => c.id.startsWith("machines.")))
    expect([command.id, command.getShortcuts()]).toEqual([command.id, []]);
  view.dispose();
});

test("a key the focused guest screen consumes reaches no window command", () => {
  const calls: string[] = [];
  const { win, view, renderer } = vmWindow(calls);
  // A guest display in the screen host that takes the keys the guest maps, as
  // a backend's surface does.
  const guest = new Box().onKeyStroke(() => ({ type: "consume" }));
  view.handle.screenHost.child(guest);
  // Chords that WOULD run if a consumed key reached the window's keymap.
  const commands = ["p", "Delete", "F5"].map((chord) =>
    new Command(`test.${chord}`, chord)
      .shortcut(chord.toLowerCase())
      .onRun(() => calls.push(chord)),
  );
  commands.push(
    new Command("test.mod-r", "Reset").shortcut("mod+r").onRun(() => calls.push("mod+r")),
  );
  for (const command of commands) win.addCommand(command);
  const presses: Array<[string, Partial<Record<"ctrl" | "shift", boolean>>]> = [
    ["p", {}],
    ["Delete", {}],
    ["F5", {}],
    ["r", { ctrl: true }],
  ];
  for (const [name, mods] of presses) key(renderer, guest.id, name, mods);
  expect(calls).toEqual([]);
  // The control: the same keys outside the guest screen do run them, so the
  // chords are live and only the guest's consume kept them away.
  for (const [name, mods] of presses) key(renderer, win.id, name, mods);
  expect(calls).toEqual(["p", "Delete", "F5", "mod+r"]);
  view.dispose();
});

test("manager command retains pending work and its original failure through disposal", async () => {
  const host = recordingEnvironment();
  const win = new Window({ frame: { name: "machines-command-retirement" } });
  host.environment.mount(win);
  const { promise: completion, reject } = Promise.withResolvers<undefined>();
  const calls: string[] = [];
  const view = buildMachinesView(win, {
    onNew() {
      calls.push("new");
      return completion;
    },
    onSettings() {},
    onStart() {},
    onPowerOff() {},
    onRemove() {},
    onImages() {},
    onSelect() {},
    onReachToggle() {},
    onReachPorts() {},
  });
  const button = requiredFixtureValue(
    win.command("machines.new"),
    "Machines declares New",
  ).toolButton();
  win.child(button);
  win.flush();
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
    expect(calls).toEqual(["new"]);
    let settled = false;
    const retirement = host.environment.retirement.settled().then(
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
    view.dispose();
    win.dispose();
    const failure = new Error("machine action failed");
    reject(failure);
    expect(await retirement).toBe(failure);
  } finally {
    view.dispose();
    win.dispose();
    host.environment.dispose();
  }
});
