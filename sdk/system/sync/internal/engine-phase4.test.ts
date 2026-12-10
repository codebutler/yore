import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";

const fixture = new URL("./engine-phase4.fixture.mjs", import.meta.url).pathname;

function runMode(mode: string) {
  const result = spawnSync(process.execPath, [fixture, mode], { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || `exit ${String(result.status)}`);
  }
  expect(result.status).toBe(0);
}

test(".syncignore excludes matched paths from scan, sync, uploads, and reloads cleanly without false tombstones", () => {
  runMode("syncignore");
});

test("read-only shares never push local changes and writable shares reject mutations from read-only peers", () => {
  runMode("read-only");
});

test("Blossom offline blob & manifest relay delivers encrypted files between non-overlapping peers and rejects unauthorized manifests", () => {
  runMode("blossom-offline");
});
