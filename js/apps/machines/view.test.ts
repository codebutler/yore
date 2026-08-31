import { expect, test } from "bun:test";
import { signal } from "../../../sdk/gui/reactive.ts";
import { RecordingRenderer, type RetainedNode } from "../../../sdk/gui/retained.ts";
import type { RetainedEvent } from "../../../sdk/platform/renderer/types.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { buildMachinesView, type VmRow } from "./view.ts";

function retainedChrome(renderer: RecordingRenderer): WindowChrome {
  return {
    root: null as never,
    mountRetained(root: RetainedNode) {
      const mounted = root.mount(renderer, "machines-window");
      return () => mounted.dispose();
    },
    setTitle() {},
    onKey() {},
    activate() {},
    visible: signal(true),
  };
}

function descendants(root: RetainedNode): RetainedNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

function press(id: RetainedNode["id"]): RetainedEvent {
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
  const view = buildMachinesView(retainedChrome(renderer), {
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

  const toolbar = descendants(view.root).find((node) => node.state.semantics.role === "toolbar");
  expect(toolbar?.childNodes.map((node) => node.state.semantics.label)).toEqual([
    "New",
    "Settings",
    "Start",
    "Power Off",
    "Remove",
    "Images",
  ]);
  expect(toolbar?.childNodes[0].childNodes[0].state).toMatchObject({
    layout: { width: { unit: "px", value: 22 }, height: { unit: "px", value: 22 } },
    content: { icon: "plus" },
  });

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
  view.vms.set([vm]);
  const name = descendants(view.root).find((node) => node.state.content.text === "Proof VM");
  const row = name?.parent?.parent;
  expect(row?.state.interactions.press).toBe(true);
  expect(row?.state.semantics.selected).toBe(false);
  renderer.emit(press(row!.id));
  expect(selected).toEqual(["proof-vm"]);

  view.selectedId.set(vm.id);
  expect(row?.state.semantics.selected).toBe(true);
  const poweredOff = descendants(row!).find((node) => node.state.content.text === "Powered Off");
  expect(poweredOff?.parent?.state.paint.foreground).toEqual({ token: "window" });
  expect(descendants(view.root).some((node) => node.state.content.text === "FreeDOS")).toBe(true);
  expect(descendants(view.root).some((node) => node.state.content.text === "128 MB")).toBe(true);
  expect(descendants(view.root).some((node) => node.state.content.text === "Powered Off")).toBe(
    true,
  );

  view.runningIds.set(new Set([vm.id]));
  expect(descendants(row!).some((node) => node.state.content.text === "Running")).toBe(true);
  expect(row?.state.semantics.selected).toBe(true);

  view.netInfo.set({
    [vm.id]: {
      ip6: "fd00::20",
      ip4: "10.0.2.20",
      url: "http://[fd00::20]/",
      reachable: true,
      portsText: "22, 80",
      mac: "02:00:00:00:00:20",
    },
  });
  const nodes = descendants(view.root);
  const checkbox = nodes.find((node) => node.kind === "checkbox");
  const input = nodes.find((node) => node.kind === "text-field");
  expect(checkbox?.state.control.checked).toBe(true);
  expect(input?.state.control).toMatchObject({ value: "22, 80", enabled: true });
  renderer.emit({ type: "change", id: checkbox!.id, value: "", checked: false });
  renderer.emit({ type: "input", id: input!.id, value: "443" });
  renderer.emit({
    type: "key",
    id: input!.id,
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
  expect(view.root.lifecycle).toBe("disposed");
  expect(renderer.unmounts).toHaveLength(1);
});
