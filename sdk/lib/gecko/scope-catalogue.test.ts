import { expect, test } from "bun:test";
import { createScopeIndexLookup } from "./scope-catalogue.ts";

test("guest scope names follow the live L3 registry across rebuilds", () => {
  let scopes: readonly { name: string; index: number }[] = [
    { name: "lan", index: 41 },
    { name: "yorenet", index: 42 },
  ];
  const lookup = createScopeIndexLookup(() => scopes);
  expect(lookup("lan")).toBe(41);
  expect(lookup("yorenet")).toBe(42);
  expect(lookup("wan0")).toBe(0);
  expect(lookup("port0")).toBe(0); // L2 IDs are not guest L3 scopes.

  scopes = [{ name: "lan", index: 51 }]; // VNet rebuilt; old 41 is retired.
  expect(lookup("lan")).toBe(51);
  expect(lookup("yorenet")).toBe(0);
  scopes = [];
  expect(lookup("lan")).toBe(0);
});

test("ambiguous and invalid scope indexes are never advertised", () => {
  let scopes = [
    { name: "lan", index: 41 },
    { name: "lan", index: 52 },
  ];
  const lookup = createScopeIndexLookup(() => scopes);
  expect(lookup("lan")).toBe(0);
  scopes = [{ name: "lan", index: 0 }];
  expect(lookup("lan")).toBe(0);
  scopes = [{ name: "lan", index: 0x100000000 }];
  expect(lookup("lan")).toBe(0);
});
