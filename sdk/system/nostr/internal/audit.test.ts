import { required as requireFixture } from "../../../std/testing/required.ts";
// sdk/system/nostr/internal/audit.test.ts
import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import {
  recordUpload,
  listUploads,
  markUploadDeleted,
  removeUploadRow,
  getUpload,
} from "./audit.ts";

import { bindServiceStorageHost } from "../../../platform/service-storage-host.ts";
import { createTestServiceStorage } from "../../../platform/service-storage-test-fixture.ts";

let release: () => void;
beforeEach(() => {
  release = bindServiceStorageHost(createTestServiceStorage());
});
afterEach(() => {
  release();
});

describe("nostr upload audit", () => {
  test("recordUpload then listUploads newest-first", async () => {
    await recordUpload({
      sha256: "aa".repeat(32),
      url: "https://cdn.example.com/" + "aa".repeat(32) + ".png",
      server: "https://cdn.example.com",
      mime: "image/png",
      size: 12,
      uploadedAt: 1000,
      sourceApp: "chirp",
    });
    await recordUpload({
      sha256: "bb".repeat(32),
      url: "https://cdn.example.com/" + "bb".repeat(32) + ".jpg",
      server: "https://cdn.example.com",
      mime: "image/jpeg",
      size: 99,
      uploadedAt: 2000,
      sourceApp: "chirp",
    });
    const rows = await listUploads();
    expect(rows).toHaveLength(2);
    expect(rows[0].uploadedAt).toBe(2000);
    expect(rows[1].uploadedAt).toBe(1000);
  });

  test("markUploadDeleted hides from includeDeleted:false", async () => {
    const row = await recordUpload({
      sha256: "cc".repeat(32),
      url: "https://cdn.example.com/x.png",
      server: "https://cdn.example.com",
      mime: "image/png",
      size: 1,
      uploadedAt: 1,
      sourceApp: "settings-yorenet",
    });
    await markUploadDeleted(row.id, 50);
    expect(
      requireFixture(
        await getUpload(row.id),
        "audit.test.ts:57: expected (await getUpload(row.id))",
      ).deletedAt,
    ).toBe(50);
    expect(await listUploads({ includeDeleted: false })).toHaveLength(0);
    expect(await listUploads({ includeDeleted: true })).toHaveLength(1);
  });

  test("removeUploadRow drops the record", async () => {
    const row = await recordUpload({
      sha256: "dd".repeat(32),
      url: "https://cdn.example.com/y.png",
      server: "https://cdn.example.com",
      mime: "image/png",
      size: 1,
      uploadedAt: 1,
      sourceApp: "chirp",
    });
    await removeUploadRow(row.id);
    expect(await getUpload(row.id)).toBeNull();
  });
});
