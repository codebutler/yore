// The slice selects real adapters at its composition root. Descriptors for
// other caller-side capabilities remain importable, with explicit refusals.
// The separate VM-local loader still supplies drawing and pure value modules.
import type { GeneratedBindingsSource } from "../../../sdk/wren/generated-bindings-source.ts";
import { GENERATED_MODULES } from "../../../sdk/wren/generated/index.ts";

export const sliceGeneratedBindings: GeneratedBindingsSource = {
  name: "the scriptc desktop slice",
  complete: false,
  generated: GENERATED_MODULES,
  libraryModules: GENERATED_MODULES.map((module) => module.path),
  async load() {
    return (await import("./slice-wren-adapters.ts")).bindings;
  },
};
