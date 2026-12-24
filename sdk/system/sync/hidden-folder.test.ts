// A hidden folder is synced only once the user has said so.
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { MessageDialogOptions } from "../dialog.ts";
import { setDialogWorkerTransport } from "../dialog/internal/transport.ts";
import { bindVfsFolders } from "../testing/internal/folders.ts";
import { agreesToSync } from "./hidden-folder.ts";

let releases: (() => void)[] = [];
let answer = false;
let asked: { message: string; opts: MessageDialogOptions }[] = [];
const links: Record<string, string> = {
  "/Home/keys": "/Home/.ssh",
  "/Home/Library/calendar/keys": "/Home/.ssh",
};

beforeEach(() => {
  asked = [];
  releases = [
    setDialogWorkerTransport({
      confirm: (message: string, opts: MessageDialogOptions) => {
        asked.push({ message, opts });
        return Promise.resolve(answer);
      },
    } as Parameters<typeof setDialogWorkerTransport>[0]),
    bindVfsFolders({
      realPath: (path) => Promise.resolve(links[path] ?? path),
      mayGive: () => Promise.resolve(),
    }),
  ];
});
afterEach(() => {
  for (const release of releases) release();
});

test("a hidden folder, or a link to one, is asked about, with Cancel in front", async () => {
  for (const path of ["/Home/.config", "/Home/keys", "/Home/Library/calendar/keys"]) {
    answer = false;
    expect(await agreesToSync(path)).toBe(false);
    answer = true;
    expect(await agreesToSync(path)).toBe(true);
  }
  expect(asked).toHaveLength(6);
  expect(asked[0]?.message).toBe("“.config” can hold passwords and keys. Sync it anyway?");
  expect(asked[0]?.opts).toMatchObject({ okLabel: "Sync", defaultButton: "cancel" });
});

test("any other folder is not asked about, nor is a program's own data", async () => {
  for (const path of ["/Home/Papers", "/Home/Library/calendar/.work"])
    expect(await agreesToSync(path)).toBe(true);
  expect(asked).toEqual([]);
});
