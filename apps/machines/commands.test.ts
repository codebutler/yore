import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { buildMachinesView, type VmRow } from "./view.ts";
import { buildVmView } from "./vm-view.ts";

function recordingWindow(renderer: RecordingRenderer): Window {
  const root = new Window({ frame: { name: "machines-commands", noTitlebar: true } });
  const mounted = root.mount(renderer, "machines-commands");
  root.own(() => mounted.unmount());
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
    const command = win.command(id)!;
    expect([id, command.getLabel(), command.getIcon(), command.getShortcuts()]).toEqual([
      id,
      label,
      icon,
      [],
    ]);
  }
  expect(win.getTitleCommands()).toEqual(["machines.images"]);
  expect(win.toolbarEntries()).toEqual(spec.map(([id]) => id));
  expect(win.toolbarLabels()).toBe("icons-and-text");
  // Run each; Settings needs a powered-off selection first.
  view.vms.set([ROW]);
  view.selectedId.set(ROW.id);
  for (const [id] of spec) win.command(id)!.run();
  expect(calls).toEqual(["new", "settings", "start", "power-off", "remove", "images"]);
  view.dispose();
});

test("Settings is enabled only for a powered-off selection; the rest never follow selection", () => {
  const { win, view } = manager([]);
  const settings = win.command("machines.settings")!;
  expect(settings.isEnabled()).toBe(false);
  view.vms.set([ROW]);
  view.selectedId.set(ROW.id);
  expect(settings.isEnabled()).toBe(true);
  view.runningIds.set(new Set([ROW.id]));
  expect(settings.isEnabled()).toBe(false);
  view.selectedId.set(null);
  view.runningIds.set(new Set());
  expect(settings.isEnabled()).toBe(false);
  for (const id of ["machines.new", "machines.start", "machines.power-off", "machines.remove"])
    expect([id, win.command(id)!.isEnabled()]).toEqual([id, true]);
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
      win.command(`machines.vm-${n}`)!.getIcon(),
    ),
  ).toEqual(icons);
  for (const n of ["pause", "reset", "power-off"]) win.command(`machines.vm-${n}`)!.run();
  expect(calls).toEqual(["pause", "reset", "power-off"]);
  view.dispose();
});

test("the Debug Console toggle is enabled from the monitor, not hidden, and checks when open", () => {
  const { win, view } = vmWindow([]);
  const debug = win.command("machines.vm-debug-console")!;
  expect(debug.isEnabled()).toBe(false);
  expect(debug.isChecked()).toBe(false);
  view.hasMonitor.set(true);
  expect(debug.isEnabled()).toBe(true);
  debug.run();
  expect(debug.isChecked()).toBe(true);
  debug.run();
  expect(debug.isChecked()).toBe(false);
  view.dispose();
});

test("a key the focused guest screen consumes runs no command", () => {
  const calls: string[] = [];
  const { win, view, renderer } = vmWindow(calls);
  // The VM window's commands carry no chord at all: every key belongs to the guest.
  for (const command of win.commands().filter((c) => c.id.startsWith("machines.")))
    expect([command.id, command.getShortcuts()]).toEqual([command.id, []]);
  for (const [key, mods] of [
    ["p", {}],
    ["r", { ctrl: true }],
    ["Delete", {}],
    ["F5", {}],
    ["Escape", {}],
  ] as const)
    renderer.emit({
      type: "key",
      id: view.screenHost.id,
      kind: "down",
      inText: false,
      key,
      code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
      modifiers: { shift: false, ctrl: false, meta: false, alt: false, ...mods },
      repeat: false,
      composing: false,
    });
  expect(calls).toEqual([]);
  view.dispose();
});
