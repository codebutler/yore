// A calendar somebody shares goes in Calendar's own folder, unless that folder
// is shared itself: then the refusal says what to do.

import { expect, test } from "bun:test";
import { YoreError } from "../../../std/errors.ts";
import {
  bindFileSystem,
  type FileSystemHost,
} from "../../../system/files/internal/files-binding.ts";
import { bindShareKeeping } from "../../../system/sync/internal/keeping.ts";
import { FOLDER_TAKEN } from "../../../system/sync/internal/placing.ts";
import { setSyncWorkerTransport } from "../../../system/sync/internal/transport.ts";
import { joinCalendarLink, joinedText } from "./sharing.ts";

test("a calendar that would lie in a shared folder says to stop sharing that first", async () => {
  let error = new YoreError("taken", FOLDER_TAKEN);
  const releases = [
    bindFileSystem({
      appDataFolder: (id: string) => `/Home/Library/${id}`,
      folder: (name: string) => `/Home/${name}`,
      uniqueName: (_parent: string, base: string) => Promise.resolve(base),
    } as unknown as FileSystemHost),
    setSyncWorkerTransport({
      joinShare: () => Promise.reject(error),
    } as unknown as Parameters<typeof setSyncWorkerTransport>[0]),
  ];
  const link = `calendar:join?s=abc&k=${"ab".repeat(32)}&name=Work&color=accent`;
  const refusal = async () =>
    String(await joinCalendarLink(link).catch((reason: unknown) => reason));
  try {
    const said = await refusal();
    expect(said).toContain("Calendar's own folder is shared");
    expect(said).toContain("Settings ▸ Sync ▸ Leave");
    // Any other failure is said as it is.
    error = new YoreError("no network", "OFFLINE");
    expect(await refusal()).toContain("no network");
  } finally {
    for (const release of releases) release();
  }
});

test("an added calendar says so when nothing keeps it in step", () => {
  const release = bindShareKeeping({ keeps: false });
  expect(joinedText("added")).toBe(
    "Calendar added. Changes made by others do not arrive on this computer yet.",
  );
  release();
  const kept = bindShareKeeping({ keeps: true });
  expect(joinedText("added")).toBe("Calendar added.");
  kept();
});
