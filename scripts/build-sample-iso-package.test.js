// scripts/build-sample-iso-package.test.js
import { test, expect } from "bun:test";
import { buildIso } from "../sdk/system/files/internal/iso-builder.ts";
import { sha256Hex } from "../sdk/system/packages/internal/verify.ts";

const FILES = {
  "/README.txt":
    "SAMPLE DISC\n===========\n\nThis disc was installed on demand from the package archive\nand mounted read-only at /Discs/Sample Disc.\n",
  "/extras/About.txt": "Installed via ensureDisc('sample'). Eject me when done.\n",
};

test("sample disc build is deterministic", async () => {
  const a = buildIso({ volumeLabel: "Sample Disc", files: FILES, joliet: true, rockRidge: true });
  const b = buildIso({ volumeLabel: "Sample Disc", files: FILES, joliet: true, rockRidge: true });
  expect(await sha256Hex(a)).toBe(await sha256Hex(b));
});
