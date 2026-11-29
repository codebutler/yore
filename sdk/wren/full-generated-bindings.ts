import type { GeneratedBindingsSource } from "./generated-bindings-source.ts";

/** Browser, Bun and test roots offer the complete desktop library lazily. */
export const fullGeneratedBindings: GeneratedBindingsSource = {
  name: "the desktop",
  complete: true,
  async load() {
    return (await import("./generated/host.ts")).GENERATED_BINDINGS;
  },
};
