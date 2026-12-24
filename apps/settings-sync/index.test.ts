import { expect, test } from "bun:test";
import { bindPortableLinkBase } from "../../sdk/platform/portable-link-base.ts";
import { bindAppRuntime, type AppFactoryContext } from "../../sdk/system/apps.ts";
import type { AppRuntime } from "../../sdk/system/apps/internal/app-runtime.ts";
import {
  setDialogWorkerTransport,
  type DialogWorkerTransport,
} from "../../sdk/system/dialog/internal/transport.ts";
import {
  setSyncWorkerTransport,
  type SyncWorkerTransport,
} from "../../sdk/system/sync/internal/transport.ts";
import type { SyncOptions } from "../../sdk/system/sync.ts";
import {
  bindFileSystem,
  type FileSystemHost,
} from "../../sdk/system/files/internal/files-binding.ts";
import { YoreError } from "../../sdk/std/errors.ts";
import { dispatchUrl, toExternalLink } from "../../sdk/system/urls.ts";
import { create } from "./index.ts";
import { manifest } from "./manifest.ts";
import { failureText } from "./store.ts";

const OWNER = "ab12cd34".repeat(8);

test("an invite that comes by link joins nothing until the user says so", async () => {
  const asked: string[] = [];
  const joined: [string, string | undefined][] = [];
  let answer = false;
  const app = create({ appId: "settings-sync" } as unknown as AppFactoryContext);
  const releases = [
    bindPortableLinkBase("https://desktop.test/"),
    setDialogWorkerTransport({
      confirm(message: string) {
        asked.push(message);
        expect(joined).toEqual([]);
        return Promise.resolve(answer);
      },
      alert: () => Promise.resolve(),
    } as unknown as DialogWorkerTransport),
    bindFileSystem({
      folder: (name: string) => (name === "sync" ? "/Home/Sync" : `/Home/${name}`),
      appDataFolder: (id: string) => `/Home/Library/${id}`,
      exists: (path: string) => Promise.resolve(path === "/Home/Sync/Shared Sync 2"),
    } as unknown as FileSystemHost),
    setSyncWorkerTransport({
      shares: () => Promise.resolve([{ localRoot: "/Home/Sync/Shared Sync" }]),
      joinShare(invite: string, options?: SyncOptions) {
        joined.push([invite, options?.localRoot]);
        // What the window shows after is not this test's.
        return Promise.reject(new Error("joined"));
      },
    } as unknown as SyncWorkerTransport),
    bindAppRuntime({
      APPS: { "settings-sync": manifest },
      loadAppModule: () => Promise.resolve(app),
    } as unknown as AppRuntime),
  ];
  try {
    const invite = `sync:join?s=secret&k=${OWNER}`;
    await dispatchUrl(invite);
    await dispatchUrl(toExternalLink(invite));
    expect(asked).toHaveLength(2);
    expect(asked[0]).toContain("ab12cd34…ab12cd34");
    expect(asked[0]).toContain("Folder: /Home/Sync/Shared Sync 3");
    expect(joined).toEqual([]);
    answer = true;
    await dispatchUrl(invite);
    // What the user was shown is where it goes.
    expect(joined).toEqual([[invite, "/Home/Sync/Shared Sync 3"]]);
  } finally {
    for (const release of releases) release();
  }
});

test("a link that is no invite says so, and asks nothing", async () => {
  const alerts: string[] = [];
  const release = setDialogWorkerTransport({
    confirm: () => Promise.reject(new Error("nothing to ask about")),
    alert: (message: string) => Promise.resolve(void alerts.push(message)),
  } as unknown as DialogWorkerTransport);
  try {
    const app = create({ appId: "settings-sync" } as unknown as AppFactoryContext);
    const links = ["sync:join?s=secret", "sync:elsewhere", "not a link"];
    for (const link of links) await app.openUrl(link);
    expect(alerts).toEqual(links.map(() => "This is not an invite link."));
  } finally {
    release();
  }
});

test("a failure says why only when the reason is one we know", () => {
  const full = new YoreError("Not enough storage to write /Home/Library/sync/x", "ENOSPC");
  expect(failureText("Couldn’t join the folder.", full)).toBe(
    "Couldn’t join the folder. Not enough disk space.",
  );
  const home = new YoreError("/Home holds the data of your apps", "HOLDS_APP_DATA");
  expect(failureText("Couldn’t sync this folder.", home)).toBe(
    "Couldn’t sync this folder. It holds the data of your apps. Choose a folder in it.",
  );
  // What went wrong is said once, then what to do.
  const refused = new YoreError("Folder policy disables sync for /System", "EACCES");
  expect(failureText("Couldn’t sync this folder.", refused)).toBe(
    "Couldn’t sync this folder. Choose another folder.",
  );
  for (const other of [new Error("boom"), new YoreError("odd", "toString"), "EEXIST", null])
    expect(failureText("Couldn’t join the folder.", other)).toBe("Couldn’t join the folder.");
});
