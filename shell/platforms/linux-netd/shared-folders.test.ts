import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writePrivately } from "../../../sdk/platform/native/linux/folder-sharing.ts";
import { descriptionFile, NOTHING_SHARED, readDescription } from "../linux-share/description.ts";
import { describeSharing, withdrawShares } from "./shared-folders.ts";

const choice = {
  network: true,
  user: "ada",
  password: "0".repeat(32),
  machines: false,
  change: ["/Work/Papers"],
};

test("each shared folder has a name of its own, and only what was chosen may change", () => {
  const { folders, network, machines } = describeSharing(choice, "ada-pc", "/home/ada", [
    "/Shared",
    "/Papers",
    "/Work/Papers",
  ]);
  expect(folders).toEqual([
    { name: "Shared", path: "/home/ada/Shared", change: false },
    { name: "Papers", path: "/home/ada/Papers", change: false },
    { name: "Papers 2", path: "/home/ada/Work/Papers", change: true },
  ]);
  expect(network).toEqual({ user: "ada", password: "0".repeat(32) });
  expect(machines).toBe(false);
});

test("nobody gets in from the network while it is off, or without a password", () => {
  const network = (part: object) =>
    describeSharing({ ...choice, ...part }, "ada-pc", "/home/ada", []).network;
  expect(network({ network: false })).toBeNull();
  expect(network({ password: null })).toBeNull();
});

test("what one that was killed shared is shared no more once the next begins", async () => {
  const runtime = mkdtempSync(join(tmpdir(), "yore-shared-"));
  try {
    const file = descriptionFile(runtime);
    writePrivately(file, describeSharing(choice, "ada-pc", "/home/ada", ["/Shared"]));
    // While another runs they are what it shares.
    expect(await withdrawShares(runtime, () => Promise.resolve(true))).toBe(false);
    expect(readDescription(file).folders).toHaveLength(1);
    expect(await withdrawShares(runtime, () => Promise.reject(new Error("no bus")))).toBe(true);
    expect(readDescription(file)).toEqual(NOTHING_SHARED);
  } finally {
    rmSync(runtime, { recursive: true, force: true });
  }
});
