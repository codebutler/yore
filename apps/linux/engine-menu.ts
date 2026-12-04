import type { LinuxEngineChoice } from "../../sdk/lib/linux.ts";

const engines = [
  ["debian", "Debian (aarch64)"],
  ["mmu", "nix-wasm (MMU)"],
  ["nommu", "nix-wasm (NOMMU)"],
] as const;

export function engineMenuModel(selected: LinuxEngineChoice, hasRollback: boolean) {
  return {
    engines: engines.map(([mode, label]) => ({
      mode,
      label,
      indicator: "radio" as const,
      checked: mode === selected,
    })),
    rollback: hasRollback ? "Roll Back Linux…" : null,
  };
}
