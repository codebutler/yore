import { expect, test } from "bun:test";
import { parseStateBaselineManifest } from "./state-baseline.ts";

test("parses a mode-bound preseeded baseline manifest", () => {
  expect(
    parseStateBaselineManifest(
      {
        format: "preseeded-state-v1",
        stateDisk: {
          member: "state-baseline.cbhd.gz",
          encoding: "gzip-cbhd-v1",
          diskBytes: 1792 * 1024 * 1024,
          system: "/nix/store/example-wasm-system",
          generation: 1,
          mode: "nommu",
        },
      },
      "nommu",
    ),
  ).toMatchObject({ generation: 1, mode: "nommu" });
});

test("rejects cross-mode and malformed baseline manifests", () => {
  const manifest = {
    format: "preseeded-state-v1",
    stateDisk: {
      member: "state-baseline.cbhd.gz",
      encoding: "gzip-cbhd-v1",
      diskBytes: 1024,
      system: "/nix/store/example-wasm-system",
      generation: 1,
      mode: "mmu",
    },
  };
  expect(() => parseStateBaselineManifest(manifest, "nommu")).toThrow(/does not match/);
  expect(parseStateBaselineManifest({}, "nommu")).toBeNull();
});
