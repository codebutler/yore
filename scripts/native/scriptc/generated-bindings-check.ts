// Executed in a fresh realm by generated-bindings-source.test.ts: the test
// preload intentionally owns a complete source in the parent realm.
import { strict as assert } from "node:assert";
import {
  bindGeneratedBindingsSource,
  generatedBindingsSource,
  hasGeneratedBindingsSource,
} from "../../../sdk/wren/generated-bindings-source.ts";
import { sliceGeneratedBindings } from "./slice-wren-bindings.ts";
import { bindWasmHost } from "../../../sdk/platform/wasm.ts";
import { engineWasmHost } from "../../../sdk/platform/engine-wasm.ts";
import { bindDesktopWorkerFactories } from "../../../shell/desktop-worker-factories.ts";
import { nativeWorkerFactories } from "../worker-factories.ts";
import { createTestVM } from "../../../sdk/wren/test-vm.ts";
import { stdlibBindings } from "../../../sdk/wren/stdlib.ts";
import { ctorList, stub, type ServiceBinding } from "../../../sdk/wren/bindings/define.ts";
import { reachable } from "../../../sdk/wren/bindings/emit-wren.ts";
import { Clipboard } from "../../../sdk/wren/generated/system/clipboard/Clipboard.ts";

assert.equal(hasGeneratedBindingsSource(), false);
assert.throws(generatedBindingsSource, /unavailable: generated Wren bindings/);
let release = bindGeneratedBindingsSource(sliceGeneratedBindings);
const firstRelease = release;
assert.throws(() => bindGeneratedBindingsSource(sliceGeneratedBindings), /already bound/);
const captured = generatedBindingsSource();
const loading = captured.load();
const selected = await loading;
let constructorsChecked = 0;
for (const desc of reachable(selected.map((binding) => binding.desc))) {
  if ((desc.kind !== "class" && desc.kind !== "value") || desc.thread === "vm") continue;
  const implementation = selected.find((binding) => binding.desc === desc)?.impl as
    | { readonly constructors?: Readonly<Record<string, unknown>> }
    | undefined;
  for (const [name, entries] of Object.entries(desc.constructors)) {
    if (!ctorList(entries).some((entry) => entry.where === "host")) continue;
    assert.equal(
      typeof implementation?.constructors?.[name],
      "function",
      `${desc.wire}.${name} needs a selected constructor adapter, even when its handles are reachable`,
    );
    constructorsChecked++;
  }
}
assert(constructorsChecked > 0);
bindWasmHost(engineWasmHost);
const releaseWorkers = bindDesktopWorkerFactories(nativeWorkerFactories);

for (const thread of ["main", "worker"] as const) {
  const vm = await createTestVM({
    thread,
    stdlib: true,
    hosts: { bindings: [stub(Clipboard, { read: () => "explicit replacement" })] },
  });
  try {
    assert.equal(
      await vm.interpret(`
      import "std/time" for Time
      import "system/clipboard" for Clipboard
      System.print(Time.now() > 0)
      System.print(Clipboard.read())
    `),
      0,
    );
    assert.equal(vm.output(), "true\nexplicit replacement\n");
    assert.equal(
      await vm.interpret(`
      import "system/files" for Files
      Files.readText("/unavailable")
    `),
      2,
    );
    assert(vm.errors().some((error) => /Files.readText is unavailable/.test(error.message)));
    vm.reset();
    release();
    assert.equal(hasGeneratedBindingsSource(), false);
    assert.equal(await vm.interpret("System.print(Time.now() > 0)"), 0);
    assert.equal(vm.output(), "true\n");
  } finally {
    await vm.dispose();
  }
  if (thread === "main") {
    release = bindGeneratedBindingsSource(sliceGeneratedBindings);
    firstRelease();
    assert.equal(hasGeneratedBindingsSource(), true);
  }
}

const releaseVerification = bindGeneratedBindingsSource(sliceGeneratedBindings);
firstRelease();
assert.equal(hasGeneratedBindingsSource(), true);
const real = (await import("../../../sdk/wren/generated/system/clipboard/host.ts")).bindings.find(
  (binding) => binding.desc === Clipboard,
) as ServiceBinding<typeof Clipboard> | undefined;
if (!real) throw new Error("Generated Clipboard binding is missing");
await assert.rejects(
  stdlibBindings({
    hosts: {
      bindings: [stub(Clipboard, { ...real.impl, read: () => "partial fake" })],
      refuseUnfaked: "desktop",
    },
  }),
  /Clipboard: missing real implementation baseline for sandbox verification/,
);
releaseVerification();
assert((await loading).length > 0);
assert.equal(hasGeneratedBindingsSource(), false);
await releaseWorkers();
console.log(
  "selected source: main and worker calls, named refusals, explicit overrides, sandbox baseline refusal",
);
