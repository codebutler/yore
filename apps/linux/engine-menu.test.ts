import { expect, test } from "bun:test";
import { engineMenuModel } from "./engine-menu.ts";

test("Engine lists three radios and checks only the selected engine", () => {
  for (const mode of ["debian", "mmu", "nommu"] as const) {
    const { engines } = engineMenuModel(mode, false);
    expect(engines.map((row) => row.label)).toEqual([
      "Debian (aarch64)",
      "nix-wasm (MMU)",
      "nix-wasm (NOMMU)",
    ]);
    expect(engines.map((row) => row.indicator)).toEqual(["radio", "radio", "radio"]);
    expect(engines.filter((row) => row.checked).map((row) => row.mode)).toEqual([mode]);
  }
});
test("Roll Back follows engine capability", () => {
  expect(engineMenuModel("debian", false).rollback).toBeNull();
  expect(engineMenuModel("mmu", true).rollback).toBe("Roll Back Linux…");
});
