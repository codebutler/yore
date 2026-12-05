import type { GeneratedBindingsSource } from "./generated-bindings-source.ts";
import { GENERATED_MODULES } from "./generated/index.ts";

/** Browser, Bun and test roots offer the complete desktop library: every
 *  module's descriptors, and its host adapters lazily. */
export const fullGeneratedBindings: GeneratedBindingsSource = {
  name: "the desktop",
  complete: true,
  generated: GENERATED_MODULES,
  libraryModules: GENERATED_MODULES.map((module) => module.path),
  async load() {
    return (await import("./generated/host.ts")).GENERATED_BINDINGS;
  },
};
