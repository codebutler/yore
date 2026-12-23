import { expect, test } from "bun:test";
import { describeSharing } from "./shared-folders.ts";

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
