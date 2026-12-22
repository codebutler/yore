// Executed in a fresh realm by sdk/wren/reduced-modules-vm.test.ts: the test
// preload binds the complete bindings source in its own realm, and a realm
// holds one source. Prints what each VM did as JSON on stdout; the test
// asserts on it.
//
// The source carries the closure of four modules and loads the host
// adapters of three of them, as a package's would (Task 4 emits one per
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
import { Box, SplitView } from "../../../../sdk/gui/toolkit.ts";
import { vfsWatch } from "../../../../sdk/system/files/internal/file-watch.ts";
import { carriedSourceModules, closeWrenModules } from "./wren-modules.ts";

const carried = closeWrenModules(["gui/toolkit", "gui/layout", "system/program", "std/color"]);
/** The brief's set, exactly as written: no closure. */
const brief = ["std/color", "system/program"];

const programHost = async () =>
  (await import("../../../../sdk/wren/generated/system/program/host.ts")).bindings;

const source: GeneratedBindingsSource = {
  name: "a packaged program",
  complete: false,
  ...carriedSourceModules(carried),
  async load() {
    return [
      ...(await import("../../../../sdk/wren/generated/gui/toolkit/host.ts")).bindings,
      ...(await import("../../../../sdk/wren/generated/gui/layout/host.ts")).bindings,
      ...(await programHost()),
    ];
  },
};

const briefSource: GeneratedBindingsSource = {
  name: "a packaged program",
  complete: false,
  ...carriedSourceModules(brief),
  load: programHost,
};

const Probe = defineService("Probe", {
  description: "Test hooks.",
  methods: {
    slider: method({}, t.handle(WidgetDesc), "A Slider, typed as a Widget."),
    split: method({}, t.handle(WidgetDesc), "A SplitView whose first pane is the Slider."),
    same: method({ widget: t.handle(WidgetDesc) }, t.bool, "Whether it is the Slider."),
    watch: method({}, t.handle(FileWatchDesc), "A FileWatch, whose module is not carried."),
  },
});

const slider = new Slider(5, 0, 10, 1);
const split = new SplitView(slider, new Box());
// Not vacuous: the host would hand this Slider over as a Slider.
const sliderClass = instanceClass(wrapWidget.wrap(slider))?.name ?? null;
const sliderFamily = instanceClass(wrapSlider.wrap(slider))?.name ?? null;

bindWasmHost(engineWasmHost);
const releaseWorkers = bindDesktopWorkerFactories(nativeWorkerFactories);

type Step = { rc: number; out: string; errors: string[] };

/** A VM on `thread` (the realm's bound source), its Probe defined. */
const boot = async (thread: "main" | "worker") => {
  const vm = await createTestVM({
    thread,
    stdlib: true,
    hosts: {
      bindings: [
        implement(Probe, {
          slider: () => wrapWidget.wrap(slider),
          split: () => wrapWidget.wrap(split),
          same: ({ widget }) => wrapWidget.unwrap(widget) === slider,
          watch: () => wrapFileWatch.wrap(vfsWatch(() => {})),
        }),
      ],
    },
  });
  await vm.interpret(`class Probe {
  static slider() { Refs_.get(Host.callJSON("probe.slider", {})) }
  static split() { Refs_.get(Host.callJSON("probe.split", {})) }
  static same(w) { Host.callJSON("probe.same", {"widget": Refs_.ref(w)}) }
  static watch() { Refs_.get(Host.callJSON("probe.watch", {})) }
}`);
  const step = async (code: string): Promise<Step> => {
    vm.reset();
    const rc = await vm.interpret(code);
    return { rc, out: vm.output(), errors: vm.errors().map((e) => e.message) };
  };
  return { vm, step };
};

/** Under the closure: every behaviour, the handle downgrade included. */
const run = async (thread: "main" | "worker") => {
  const { vm, step } = await boot(thread);
  try {
    return {
      // First, before anything imports gui/layout: the SplitView's module
      // loads on its arrival (ClassModules_), and its carried member
      // paneA, typed Widget, hands over the Slider.
      lazy: await step(`var s = Probe.split()
System.print(s.type.name)
var p = s.paneA
System.print(p.type.name)
System.print(Probe.same(p))`),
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

/** Under the brief's two modules, as written. */
const runBrief = async (thread: "main" | "worker") => {
  const { vm, step } = await boot(thread);
  try {
    return {
      color: await step('import "std/color" for Color\nSystem.print(Color)'),
      files: await step('import "system/files" for Files\nSystem.print(Files)'),
      bare: await step('import "system/dialog"'),
      bareAgain: await step('import "system/dialog"'),
      forAfterBare: await step('import "system/dialog" for Dialog\nSystem.print(Dialog)'),
      modules: await step('System.print(Runtime.modules.join(","))'),
    };
  } finally {
    await vm.dispose();
  }
};

try {
  let release = bindGeneratedBindingsSource(source);
  const main = await run("main");
  const worker = await run("worker");
  release();
  release = bindGeneratedBindingsSource(briefSource);
  const briefMain = await runBrief("main");
  const briefWorker = await runBrief("worker");
  release();
  console.log(
    JSON.stringify({
      carried,
      brief,
      sliderClass,
      sliderFamily,
      main,
      worker,
      briefMain,
      briefWorker,
    }),
  );
} finally {
  await releaseWorkers();
}
