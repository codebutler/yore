// A `sync:join?…` link asks before a folder is joined: its name, where it goes
// and what its members can do. Two shares never land in one folder.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { YoreError } from "../../std/errors.ts";
import type { MessageDialogOptions } from "../dialog.ts";
import { setDialogWorkerTransport } from "../dialog/internal/transport.ts";
import { bindFileSystem, type FileSystemHost } from "../files/internal/files-binding.ts";
import type { SyncOptions, SyncShare } from "../sync.ts";
import { FOLDER_TAKEN } from "./internal/placing.ts";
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
let told: string[] = [];
/** Folders a join is refused for, though nothing seems to be there. */
let refusing: string[] = [];
/** What an answer waits for. */
let held: Promise<unknown> = Promise.resolve();

beforeEach(() => {
  answer = true;
  asked = [];
  joined = [];
  taken = [];
  known = [];
  told = [];
  refusing = [];
  held = Promise.resolve();
  releases = [
    setDialogWorkerTransport({
      confirm: (message: string, opts: MessageDialogOptions) => {
        asked.push({ message, opts });
        return held.then(() => answer);
      },
      alert: (message: string) => Promise.resolve(void told.push(message)),
    } as Parameters<typeof setDialogWorkerTransport>[0]),
    setSyncWorkerTransport({
      shares: () => Promise.resolve(known),
      // A share's id is its secret here; one that has none was left meanwhile.
      invite: (id?: string) =>
        id ? Promise.resolve(buildSyncJoinUrl(id, HOST)) : Promise.reject(new Error("no share")),
      joinShare: (link: string, options?: SyncOptions) => {
        // As placing.ts does: a folder another share has is refused.
        const localRoot = options?.localRoot ?? "";
        if (refusing.includes(localRoot) || known.some((share) => share.localRoot === localRoot))
          return Promise.reject(new YoreError("taken", FOLDER_TAKEN));
        known.push({ localRoot });
        joined.push({ link, options });
        return Promise.resolve({ id: "s1", name: "Photos" });
      },
    } as unknown as Parameters<typeof setSyncWorkerTransport>[0]),
    bindFileSystem({
      folder: (name: string) => (name === "sync" ? "/Home/Sync" : `/Home/${name}`),
      appDataFolder: (id: string) => `/Home/Library/${id}`,
      exists: (path: string) => Promise.resolve(taken.includes(path)),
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
  expect(asked[0]?.message).toEndWith("Folder: /Home/Sync/Photos");
  expect(asked[0]?.message).toContain("Everyone in it can change and delete the files in it.");
  await joinFromLink(buildSyncJoinUrl("abc", HOST, { role: "read-only" }));
  expect(asked[1]?.message).toContain("“Shared Sync”");
  expect(asked[1]?.message).toContain("Your changes are not sent.");
  expect(asked[0]?.opts).toMatchObject({
    title: "Join Shared Folder",
    okLabel: "Join",
    defaultButton: "cancel",
  });
});

test("agreed, it joins in the folder the question named, never one already in use", async () => {
  taken = ["/Home/Sync/Photos"];
  known = [{ localRoot: "/Home/Sync/Photos 2" }];
  const link = buildSyncJoinUrl("abc", HOST, { name: "Photos" });
  await joinFromLink(link);
  expect(asked[0]?.message).toEndWith("Folder: /Home/Sync/Photos 3");
  expect(joined).toEqual([{ link, options: { localRoot: "/Home/Sync/Photos 3" } }]);
});

test("a folder of another spelling, or with a share in it, is not free, and none is inside a share", async () => {
  known = [
    { localRoot: "/Home/Sync/photos" },
    { localRoot: "/Home/Sync/Photos 2/Trips" },
    { localRoot: "/Home/Sync/Cafe\u0301" },
  ];
  await joinFromLink(buildSyncJoinUrl("abc", HOST, { name: "Photos" }));
  await joinFromLink(buildSyncJoinUrl("xyz", HOST, { name: "Caf\u00e9" }));
  expect(joined.map(({ options }) => options?.localRoot)).toEqual([
    "/Home/Sync/Photos 3",
    "/Home/Sync/Caf\u00e9 2",
  ]);
  known = [{ localRoot: "/Home/sync" }];
  const refused = await joinFromLink(buildSyncJoinUrl("def", HOST, { name: "Notes" })).catch(
    (error: unknown) => error,
  );
  expect(refused).toMatchObject({ code: FOLDER_TAKEN });
  expect(asked).toHaveLength(2);
});

test("two links with one name, agreed to together, get a folder each, and the question says so", async () => {
  // Both questions are open before either is answered.
  let agree: () => void = () => {};
  held = new Promise((resolve) => {
    agree = resolve;
  });
  const one = joinFromLink(buildSyncJoinUrl("abc", HOST, { name: "Photos" }));
  const two = joinFromLink(buildSyncJoinUrl("xyz", HOST, { name: "Photos" }));
  for (let n = 0; n < 20 && asked.length < 2; n++) await Promise.resolve();
  expect(asked).toHaveLength(2);
  agree();
  await Promise.all([one, two]);
  expect(joined.map(({ options }) => options?.localRoot ?? "").sort()).toEqual([
    "/Home/Sync/Photos",
    "/Home/Sync/Photos 2",
  ]);
  expect(asked).toHaveLength(3);
  expect(asked[2]?.message).toEndWith("Folder: /Home/Sync/Photos 2");
});

test("a link to a share that is here already says where it is, and asks nothing", async () => {
  const mine = { id: "abc", name: "Trips", localRoot: "/Home/Documents/Trips" };
  known = [{ id: "xyz", name: "Photos", localRoot: "/Home/Sync/Photos" }, mine];
  expect(await joinFromLink(buildSyncJoinUrl("abc", HOST, { name: "Photos" }))).toMatchObject(mine);
  // Its name here, and not the one in the link.
  expect(told).toEqual(["“Trips” is already on this computer.\n\nFolder: /Home/Documents/Trips"]);
  expect([asked, joined]).toEqual([[], []]);
});

test("a folder that is refused, and is named again, is not asked about again", async () => {
  refusing = ["/Home/Sync/Photos"];
  const refused = await joinFromLink(buildSyncJoinUrl("abc", HOST, { name: "Photos" })).catch(
    (error: unknown) => error,
  );
  expect(refused).toMatchObject({ code: FOLDER_TAKEN });
  expect(asked).toHaveLength(1);
  expect(joined).toEqual([]);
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
