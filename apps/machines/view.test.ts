import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { WidgetEvent } from "../../sdk/platform/renderer/types.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { buildMachinesView, type VmRow } from "./view.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";

function recordingWindow(renderer: RecordingRenderer, target = "test-window"): Window {
  const root = new Window({ frame: { name: target, noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, target);
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

function press(id: WidgetNode["id"]): WidgetEvent {
  return {
    type: "press",
    id,
    button: 0,
    clientX: 20,
    clientY: 20,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 200, bottom: 48, width: 200, height: 48 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  };
}

test("Machines manager retains toolbar, VM selection, details, network controls, and disposal", () => {
  const renderer = new RecordingRenderer();
  const selected: string[] = [];
  const reach: Array<[string, boolean]> = [];
  const ports: Array<[string, string]> = [];
  const view = buildMachinesView(recordingWindow(renderer), {
    onNew() {},
    onSettings() {},
    onStart() {},
    onPowerOff() {},
    onRemove() {},
    onImages() {},
    onSelect: (id) => selected.push(id),
    onReachToggle: (id, value) => reach.push([id, value]),
    onReachPorts: (id, value) => ports.push([id, value]),
  });
  expect(renderer.mounts).toHaveLength(1);

  // The toolbar is the window's slot: six commands, icon over label.
  const win = view.handle.root;
  const ids = [
    "machines.new",
    "machines.settings",
    "machines.start",
    "machines.power-off",
    "machines.remove",
    "machines.images",
  ];
  expect(win.toolbarEntries()).toEqual(ids);
  expect(win.toolbarLabels()).toBe("icons-and-text");
  expect(ids.map((id) => win.command(id)?.getLabel())).toEqual([
    "New",
    "Settings",
    "Start",
    "Power Off",
    "Remove",
    "Images",
  ]);
  expect(win.command("machines.new")?.getIcon()).toBe("plus");

  const vm: VmRow = {
    id: "proof-vm",
    name: "Proof VM",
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
  view.handle.vms.set([vm]);
  const name = descendants(view.handle.root).find((node) => node.state.content.text === "Proof VM");
  const row = name?.parent?.parent;
  expect(row?.state.interactions.press).toBe(true);
  expect(row?.state.semantics.selected).toBe(false);
  renderer.emit(
    press(
      requiredFixtureValue(
        row,
        "Machines manager retains toolbar, VM selection, details, network controls, and disposal requires row",
      ).id,
    ),
  );
  expect(selected).toEqual(["proof-vm"]);

  view.handle.selectedId.set(vm.id);
  expect(row?.state.semantics.selected).toBe(true);
  const poweredOff = descendants(
    requiredFixtureValue(
      row,
      "Machines manager retains toolbar, VM selection, details, network controls, and disposal requires row",
    ),
  ).find((node) => node.state.content.text === "Powered Off");
  expect(poweredOff?.parent?.state.paint.foreground).toEqual({ token: "window" });
  expect(descendants(view.handle.root).some((node) => node.state.content.text === "FreeDOS")).toBe(
    true,
  );
  expect(descendants(view.handle.root).some((node) => node.state.content.text === "128 MB")).toBe(
    true,
  );
  expect(
    descendants(view.handle.root).some((node) => node.state.content.text === "Powered Off"),
  ).toBe(true);

  view.handle.runningIds.set(new Set([vm.id]));
  expect(
    descendants(
      requiredFixtureValue(
        row,
        "Machines manager retains toolbar, VM selection, details, network controls, and disposal requires row",
      ),
    ).some((node) => node.state.content.text === "Running"),
  ).toBe(true);
  expect(row?.state.semantics.selected).toBe(true);

  view.handle.netInfo.set({
    [vm.id]: {
      ip6: "fd00::20",
      ip4: "10.0.2.20",
      url: "http://[fd00::20]/",
      reachable: true,
      portsText: "22, 80",
      mac: "02:00:00:00:00:20",
    },
  });
  const nodes = descendants(view.handle.root);
  const checkbox = nodes.find((node) => node.kind === "checkbox");
  const input = nodes.find((node) => node.kind === "text-field");
  expect(checkbox?.state.control.checked).toBe(true);
  expect(input?.state.control).toMatchObject({ value: "22, 80", enabled: true });
  renderer.emit({
    type: "change",
    id: requiredFixtureValue(
      checkbox,
      "Machines manager retains toolbar, VM selection, details, network controls, and disposal requires checkbox",
    ).id,
    value: "",
    checked: false,
  });
  renderer.emit({
    type: "input",
    id: requiredFixtureValue(
      input,
      "Machines manager retains toolbar, VM selection, details, network controls, and disposal requires input",
    ).id,
    value: "443",
  });
  renderer.emit({
    type: "key",
    id: requiredFixtureValue(
      input,
      "Machines manager retains toolbar, VM selection, details, network controls, and disposal requires input",
    ).id,
    kind: "down",
    key: "Enter",
    code: "Enter",
    repeat: false,
    composing: false,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(reach).toEqual([[vm.id, false]]);
  expect(ports).toEqual([[vm.id, "443"]]);

  view.dispose();
  view.dispose();
  // A view is one content generation of its window: dispose empties the window
  // and leaves the frame mounted for the next generation (see mountView).
  expect(view.handle.root.lifecycle).toBe("mounted");
  expect(view.handle.root.childNodes).toHaveLength(0);
  expect(renderer.unmounts).toHaveLength(0);
});
