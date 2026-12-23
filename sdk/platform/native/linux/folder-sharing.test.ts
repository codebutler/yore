import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DBusError, type DBusConnection } from "./dbus/connection.ts";
import { folderSharingFile, linuxFolderSharing } from "./folder-sharing.ts";

let settings = "";
beforeEach(() => {
  settings = mkdtempSync(join(tmpdir(), "yore-sharing-"));
});
afterEach(() => {
  rmSync(settings, { recursive: true, force: true });
});

function host(answer: (member: string) => unknown[] = () => [[]]) {
  const calls: string[] = [];
  const bus = {
    call: ({ member }: { member: string }) => {
      calls.push(member);
      return Promise.resolve().then(() => answer(member));
    },
  } as unknown as DBusConnection;
  const sharing = linuxFolderSharing({
    settings,
    uid: 1000,
    runtime: settings,
    bus: () => Promise.resolve(bus),
  });
  return { sharing, calls };
}
const HASH = new Uint8Array(16).fill(0xab);

test("the network is let in only with a password, which nobody else reads", async () => {
  const { sharing, calls } = host();
  await expect(sharing.setNetwork(true)).rejects.toThrow("password");
  expect(calls).toEqual([]);
  sharing.setAccount("ada", HASH);
  await sharing.setNetwork(true);
  expect(calls).toEqual(["ListUnitFilesByPatterns", "EnableUnitFiles", "Reload", "StartUnit"]);
  expect(sharing.read()).toMatchObject({ network: true, user: "ada", machines: false });
  expect(statSync(folderSharingFile(settings)).mode & 0o077).toBe(0);
});

test("refused leave to switch it on leaves it off; to switch it off, off all the same", async () => {
  let isAllowed = true;
  const { sharing } = host(() => {
    if (isAllowed) return [[]];
    throw new DBusError("org.freedesktop.DBus.Error.AccessDenied", "no");
  });
  sharing.setAccount("ada", HASH);
  isAllowed = false;
  await expect(sharing.setNetwork(true)).rejects.toThrow("administrator");
  expect(sharing.read().network).toBe(false);
  isAllowed = true;
  await sharing.setNetwork(true);
  isAllowed = false;
  await sharing.setNetwork(false);
  expect(sharing.read().network).toBe(false);
});

test("two users of one computer do not share at one port", async () => {
  const other = "/etc/systemd/system/yore-share@1001.socket";
  const { sharing } = host((member) =>
    member === "ListUnitFilesByPatterns" ? [[[other, "enabled"]]] : [[]],
  );
  sharing.setAccount("ada", HASH);
  await expect(sharing.setNetwork(true)).rejects.toThrow("Another user");
});
