// Executed in a fresh realm by sdk/wren/reduced-modules-vm.test.ts: the test
// preload binds the complete bindings source in its own realm, and a realm
// holds one source. Prints what each VM did as JSON on stdout; the test
// asserts on it.
//
// The source carries the closure of three modules and loads the host
// adapters of two of them, as a package's would (Task 4 emits one per
// package). gui/values is not carried, but its host adapters ARE loaded
// here, so Slider's family is registered and a Slider handed over as a
// Widget would cross as a Slider if nothing downgraded it.

import type { GeneratedBindingsSource } from "../../../../sdk/wren/generated-bindings-source.ts";
import { bindGeneratedBindingsSource } from "../../../../sdk/wren/generated-bindings-source.ts";
import { bindWasmHost } from "../../../../sdk/platform/wasm.ts";
import { engineWasmHost } from "../../../../sdk/platform/engine-wasm.ts";
import { bindDesktopWorkerFactories } from "../../../../shell/desktop-worker-factories.ts";
import { nativeWorkerFactories } from "../../worker-factories.ts";
import { createTestVM } from "../../../../sdk/wren/test-vm.ts";
import {
  defineService,
  implement,
  instanceClass,
  method,
} from "../../../../sdk/wren/bindings/define.ts";
import { t } from "../../../../sdk/wren/bindings/types.ts";
import { Widget as WidgetDesc } from "../../../../sdk/wren/generated/gui/toolkit/index.ts";
import { FileWatch as FileWatchDesc } from "../../../../sdk/wren/generated/system/files/index.ts";
import { wrapWidget } from "../../../../sdk/wren/generated/gui/toolkit/host.ts";
import { wrapSlider } from "../../../../sdk/wren/generated/gui/values/host.ts";
import { wrapFileWatch } from "../../../../sdk/wren/generated/system/files/host.ts";
import { Slider } from "../../../../sdk/gui/values.ts";
import { vfsWatch } from "../../../../sdk/system/files/internal/file-watch.ts";
import { closeWrenModules } from "./wren-modules.ts";

const carried = closeWrenModules(["gui/toolkit", "system/program", "std/color"]);

const source: GeneratedBindingsSource = {
  name: "a packaged program",
  complete: false,
  modules: carried,
  async load() {
    return [
      ...(await import("../../../../sdk/wren/generated/gui/toolkit/host.ts")).bindings,
      ...(await import("../../../../sdk/wren/generated/system/program/host.ts")).bindings,
    ];
  },
};

const Probe = defineService("Probe", {
  description: "Test hooks.",
  methods: {
    slider: method({}, t.handle(WidgetDesc), "A Slider, typed as a Widget."),
    same: method({ widget: t.handle(WidgetDesc) }, t.bool, "Whether it is the Slider."),
    watch: method({}, t.handle(FileWatchDesc), "A FileWatch, whose module is not carried."),
  },
});

const slider = new Slider(5, 0, 10, 1);
// Not vacuous: the host would hand this Slider over as a Slider.
const sliderClass = instanceClass(wrapWidget.wrap(slider))?.name ?? null;
const sliderFamily = instanceClass(wrapSlider.wrap(slider))?.name ?? null;

bindWasmHost(engineWasmHost);
const releaseWorkers = bindDesktopWorkerFactories(nativeWorkerFactories);
const release = bindGeneratedBindingsSource(source);

const run = async (thread: "main" | "worker") => {
  const vm = await createTestVM({
    thread,
    stdlib: true,
    hosts: {
      bindings: [
        implement(Probe, {
          slider: () => wrapWidget.wrap(slider),
          same: ({ widget }) => wrapWidget.unwrap(widget) === slider,
          watch: () => wrapFileWatch.wrap(vfsWatch(() => {})),
        }),
      ],
    },
  });
  const step = async (code: string) => {
    vm.reset();
    const rc = await vm.interpret(code);
    return { rc, out: vm.output(), errors: vm.errors().map((e) => e.message) };
  };
  try {
    await vm.interpret(`class Probe {
  static slider() { Refs_.get(Host.callJSON("probe.slider", {})) }
  static same(w) { Host.callJSON("probe.same", {"widget": Refs_.ref(w)}) }
  static watch() { Refs_.get(Host.callJSON("probe.watch", {})) }
}`);
    return {
      color: await step('import "std/color" for Color\nSystem.print(Color)'),
      files: await step('import "system/files" for Files\nSystem.print(Files)'),
      filesAgain: await step('import "system/files" for Files\nSystem.print(Files)'),
      apps: await step('import "apps" for Apps'),
      nowhere: await step('import "nowhere" for Thing'),
      modules: await step('System.print(Runtime.modules.join(","))'),
      handle: await step(`import "gui/toolkit" for Widget
var w = Probe.slider()
System.print(w.type.name)
System.print(w is Widget)
w.tag = "knob"
System.print(w.tag)
System.print(Probe.same(w))`),
      uncarried: await step("Probe.watch()"),
    };
  } finally {
    await vm.dispose();
  }
};

try {
  const main = await run("main");
  const worker = await run("worker");
  console.log(JSON.stringify({ carried, sliderClass, sliderFamily, main, worker }));
} finally {
  release();
  await releaseWorkers();
}
