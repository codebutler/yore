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
import { dispatchUrl, toExternalLink } from "../../sdk/system/urls.ts";
import { create } from "./index.ts";
import { manifest } from "./manifest.ts";

const OWNER = "ab12cd34".repeat(8);

test("an invite that comes by link joins nothing until the user says so", async () => {
  const asked: string[] = [];
  const joined: string[] = [];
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
    } as unknown as DialogWorkerTransport),
    setSyncWorkerTransport({
      joinShare(invite: string) {
        joined.push(invite);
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
    expect(asked[0]).toContain("files will come to a new folder on this computer");
    expect(joined).toEqual([]);
    answer = true;
    await dispatchUrl(invite);
    expect(joined).toEqual([invite]);
  } finally {
    for (const release of releases) release();
  }
});
