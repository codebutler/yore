// A `sync:join?…` link asks before a folder is joined: its name, where it goes
// and what its members can do. Two shares never land in one folder.

import { afterEach, beforeEach, expect, test } from "bun:test";
import type { MessageDialogOptions } from "../dialog.ts";
import { setDialogWorkerTransport } from "../dialog/internal/transport.ts";
import { bindFileSystem, type FileSystemHost } from "../files/internal/files-binding.ts";
import type { SyncOptions, SyncShare } from "../sync.ts";
import { setSyncWorkerTransport } from "./internal/transport.ts";
import { buildSyncJoinUrl, parseSyncJoinParams } from "./invite.ts";
import { joinFromLink } from "./join-link.ts";

const HOST = "ab".repeat(32);
let releases: (() => void)[] = [];
let answer = true;
let asked: { message: string; opts: MessageDialogOptions }[] = [];
let joined: { link: string; options: SyncOptions | undefined }[] = [];
let taken: string[] = [];
let known: Partial<SyncShare>[] = [];

beforeEach(() => {
  answer = true;
  asked = [];
  joined = [];
  taken = [];
  known = [];
  releases = [
    setDialogWorkerTransport({
      confirm: (message: string, opts: MessageDialogOptions) => {
        asked.push({ message, opts });
        return Promise.resolve(answer);
      },
    } as Parameters<typeof setDialogWorkerTransport>[0]),
    setSyncWorkerTransport({
      shares: () => Promise.resolve(known),
      joinShare: (link: string, options?: SyncOptions) => {
        joined.push({ link, options });
        return Promise.resolve({ id: "s1", name: "Photos" });
      },
    } as unknown as Parameters<typeof setSyncWorkerTransport>[0]),
    bindFileSystem({
      folder: (name: string) => (name === "sync" ? "/Home/Sync" : `/Home/${name}`),
      stat: (path: string) => Promise.resolve(taken.includes(path) ? { path } : null),
    } as unknown as FileSystemHost),
  ];
});

afterEach(() => {
  for (const release of releases) release();
});

test("the question names the folder, its place and what members can do; Cancel is the default", async () => {
  answer = false;
  expect(await joinFromLink(buildSyncJoinUrl("abc", HOST, { name: "Photos" }))).toBeNull();
  expect(joined).toEqual([]);
  expect(asked[0]?.message).toContain("“Photos”");
  expect(asked[0]?.message).toContain("/Home/Sync/Photos,");
  expect(asked[0]?.message).toContain("its members can add, change and delete the files in it");
  await joinFromLink(buildSyncJoinUrl("abc", HOST, { role: "read-only" }));
  expect(asked[1]?.message).toContain("“Shared Sync”");
  expect(asked[1]?.message).toEndWith("Your own changes are not sent to them.");
  expect(asked[0]?.opts).toMatchObject({
    title: "Join This Shared Folder?",
    okLabel: "Join",
    defaultButton: "cancel",
  });
});

test("agreed, it joins in the folder the question named, never one already in use", async () => {
  taken = ["/Home/Sync/Photos"];
  known = [{ localRoot: "/Home/Sync/Photos 2" }];
  const link = buildSyncJoinUrl("abc", HOST, { name: "Photos" });
  await joinFromLink(link);
  expect(asked[0]?.message).toContain("/Home/Sync/Photos 3,");
  expect(joined).toEqual([{ link, options: { localRoot: "/Home/Sync/Photos 3" } }]);
});

test("a link that is no invite asks nothing and joins nothing", async () => {
  expect(await joinFromLink("sync:")).toBeNull();
  expect(await joinFromLink("not a link")).toBeNull();
  expect([asked, joined]).toEqual([[], []]);
});

test.each(["../Documents", "a/b", ".hidden", "", "x".repeat(200), "a\nb"])(
  "an invite's name is one plain folder name, not %j",
  (name) => {
    const url = new URL(`sync:join?s=abc&k=${HOST}`);
    url.searchParams.set("n", name);
    expect(parseSyncJoinParams(url)?.name).toBeUndefined();
    expect(buildSyncJoinUrl("abc", HOST, { name })).not.toContain("&n=");
  },
);
