import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { parseProject } from "../../sdk/wren/runtime/project-model.ts";
import { createTestVM, deferred, tick } from "../../sdk/wren/test-vm.ts";
import {
  defineService,
  implement,
  method,
  type WrenCallback,
} from "../../sdk/wren/bindings/index.ts";
import { emitWren, reachable } from "../../sdk/wren/bindings/emit-wren.ts";
import { t } from "../../sdk/wren/bindings/types.ts";
import type { HostBindings } from "../../sdk/wren/bindings/dispatch.ts";

const FORM = `
class FormLoadEvent {}
class FormUnloadEvent {}
class FakeControl {
  __shared as FakeControl or Null
  construct new() { _text = "" }
  static shared {
    if (__shared == null) __shared = FakeControl.new()
    return __shared
  }
  onPaneNeeded(fn) { null }
  paneContent(id, widget) { null }
  configurePanel(options) { null }
  floating() { null }
  viewMenu() { null }
  menu(value) { null }
  tabs(value) { null }
  getActiveTab() { null }
  rows=(value) { null }
  enabled=(value) { null }
  checked=(value) { null }
  label=(value) { null }
  icon=(value) { null }
  text=(value) { _text = value }
  text { _text }
}
class Form {
  documents { FakeControl.shared }
  dock { FakeControl.shared }
  panelsButton { FakeControl.shared }
  hosts { FakeControl.shared }
  control { FakeControl.shared }
  sendKey { FakeControl.shared }
  remoteDisplay { FakeControl.shared }
  disconnect { FakeControl.shared }
  statusText { FakeControl.shared }
}
`;

const DISCOVERY = `
class RemoteDesktopClient {
  static resolveRemoteDesktopAddress(value) { null }
}
class RemoteDesktopViewer {
  construct new() {}
}
class HostEvent {
  construct new() {}
  hosts { null }
}
class RemoteDesktopDiscovery {
  __shared as RemoteDesktopDiscovery or Null
  construct new() { __shared = this }
  static shared { __shared }
  onHosts(fn) { _onHosts = fn }
  start() { PortholeProbe.wait() }
  trigger() { _onHosts.call(HostEvent.new()) }
  close() { null }
}
class Forms {}
`;

test("Porthole load clears its connecting status after an early onHosts failure", async () => {
  const Probe = defineService("PortholeProbe", {
    description: "Keeps a discovery event while discovery start waits.",
    methods: {
      wait: method({}, t.void, "Wait for discovery."),
      keep: method({ fn: t.fn({}) }, t.void, "Keep a discovery event."),
    },
  });
  const source = await readFile(new URL("./porthole.wap", import.meta.url), "utf8");
  const porthole = requiredFixtureValue(
    parseProject(source).forms.find((form) => form.doc.form.name === "Porthole"),
    'Porthole load clears its connecting status after an early onHosts failure requires parseProject(source).forms.find((form) => form.doc.form.name === "Porthole")',
  );
  const started = deferred<undefined>();
  let block: WrenCallback<Record<string, never>> | null = null;
  let bindings: HostBindings | null = null;
  const vm = await createTestVM({
    stdlib: true,
    library: emitWren(reachable([Probe])),
    modules: {
      "gui/form": FORM,
      "gui/commands": "class CommandRunEvent {}",
      "system/program": "class Program { static onUrl(fn) { null } }",
    },
    hosts: {
      bindings: [
        implement(Probe, {
          wait: () => started.promise,
          keep: ({ fn }) => void (block = fn),
        }),
      ],
      onBindings: (value) => void (bindings = value),
    },
  });
  try {
    const code = porthole.doc.code
      .replace(
        'import "net/remote-desktop-client" for RemoteDesktopClient, RemoteDesktopDiscovery, RemoteDesktopViewer',
        "",
      )
      .replace("class Porthole is Form {", "class Porthole is Form {\n  construct new() {}");
    expect(await vm.interpret(`${DISCOVERY}\n${code}`)).toBe(0);
    const loading = vm.interpret(`var porthole = Porthole.new()
PortholeProbe.keep { RemoteDesktopDiscovery.shared.trigger() }
porthole.formLoad(null)
import "gui/form" for FakeControl
System.print(FakeControl.shared.text)`);
    for (
      let i = 0;
      i < 100 &&
      !requiredFixtureValue<HostBindings>(
        bindings,
        "Porthole load clears its connecting status after an early onHosts failure requires bindings",
      ).parked();
      i++
    )
      await tick();
    expect({
      parked: requiredFixtureValue<HostBindings>(
        bindings,
        "Porthole load clears its connecting status after an early onHosts failure requires bindings",
      ).parked(),
      errors: vm.errors(),
      output: vm.output(),
    }).toEqual({
      parked: true,
      errors: [],
      output: "",
    });
    requiredFixtureValue(
      block,
      "Porthole load clears its connecting status after an early onHosts failure requires block",
    )({});
    for (let i = 0; i < 100 && !vm.errors().length; i++) await tick();
    expect(vm.errors().some((error) => error.type === 1)).toBe(true);
    started.resolve(undefined);
    expect(await loading).toBe(0);
    expect(vm.output()).toBe("\n");
  } finally {
    started.resolve(undefined);
    await vm.dispose();
  }
});
