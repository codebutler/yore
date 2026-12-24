import { required as requireFixture } from "../../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";

import type { UserFsBackend } from "./user-fs-contract.ts";

export interface UserFsConformanceOptions {
  /** Whether an append-built `blobs` record reads back with its original
   *  parts. A literal file tree stores one file and reads back one part
   *  (docs/yorefs-storage.md retires Blob-array packing); the bytes match
   *  either way. */
  readonly preservesBlobParts?: boolean;
}

export function defineUserFsConformance(
  label: string,
  createBackend: () => UserFsBackend,
  options: UserFsConformanceOptions = {},
) {
  const preservesBlobParts = options.preservesBlobParts ?? true;
  describe(`${label} userFS conformance`, () => {
    test("keeps stable inode identity across overwrite and move", async () => {
      const fs = createBackend();
      try {
        await fs.init();
        await fs.mkdir("/Documents");
        const created = await fs.write("/Documents/note.txt", {
          type: "file",
          body: "one",
        });
        const overwritten = await fs.write("/Documents/note.txt", {
          type: "file",
          body: "two",
        });
        expect(overwritten.id).toBe(created.id);
        const moved = await fs.move("/Documents/note.txt", "/Documents/renamed.txt");
        expect(moved.id).toBe(created.id);
        expect(await fs.pathFor(created.id)).toBe("/Documents/renamed.txt");
        expect((await fs.readById(created.id)).body).toBe("two");
      } finally {
        await fs.dispose();
      }
    });

    test("a patch with new text replaces a blob-backed file's bytes", async () => {
      const fs = createBackend();
      try {
        await fs.init();
        await fs.mkdir("/Documents");
        const made = await fs.write("/Documents/made.txt", {
          type: "file",
          blob: new Blob(["hello"]),
          size: 5,
        });
        // An editor saves text by id, without a size.
        await fs.patchById(made.id, { body: "a longer saved text" });
        const byId = await fs.readById(made.id);
        expect(byId.body).toBe("a longer saved text");
        expect(byId.blob).toBeUndefined();
        expect(byId.size).toBeUndefined();
        await fs.patch("/Documents/made.txt", { blob: new Blob(["bytes"]), size: 5 });
        await fs.patch("/Documents/made.txt", { body: "text again" });
        const byPath = await fs.read("/Documents/made.txt");
        expect(byPath.body).toBe("text again");
        expect(byPath.blob).toBeUndefined();
        expect(byPath.blobs).toBeUndefined();
      } finally {
        await fs.dispose();
      }
    });

    test("preserves Blob parts and named forks in live and version records", async () => {
      const fs = createBackend();
      try {
        await fs.init();
        await fs.mkdir("/Files");
        const created = await fs.write("/Files/classic.bin", {
          type: "file",
          blobs: [
            new Blob([new Uint8Array([1, 2])], { type: "application/octet-stream" }),
            new Blob([new Uint8Array([3])], { type: "application/octet-stream" }),
          ],
          forks: {
            rsrc: new Blob([new Uint8Array([4, 5])], {
              type: "application/x-mac-resource-fork",
            }),
          },
          mime: "application/octet-stream",
          size: 3,
        });
        await fs.checkpointById(created.id);
        await fs.patchById(created.id, {
          blobs: [new Blob([new Uint8Array([9])])],
        });
        const versions = await fs.listVersionsById(created.id);
        expect(versions).toHaveLength(1);
        const prior = await fs.readVersionById(created.id, versions[0].vid);
        const parts = prior?.snapshot.blobs as Blob[];
        const forks = prior?.snapshot.forks as Record<string, Blob>;
        if (preservesBlobParts) expect(parts).toHaveLength(2);
        expect([...new Uint8Array(await new Blob(parts).arrayBuffer())]).toEqual([1, 2, 3]);
        expect(forks.rsrc.type).toBe("application/x-mac-resource-fork");
        expect([...new Uint8Array(await forks.rsrc.arrayBuffer())]).toEqual([4, 5]);
      } finally {
        await fs.dispose();
      }
    });

    test("what was written while a file kept no versions becomes one once it does", async () => {
      const fs = createBackend();
      try {
        await fs.init();
        for (const asks of [false, true]) {
          const path = `/letter ${String(asks)}`;
          const { id } = await fs.write(path, { type: "file", body: "first" });
          await fs.checkpointById(id);
          await fs.write(path, { type: "file", body: "second", versioning: false });
          await fs.patch(path, { versioning: true });
          if (asks) await fs.checkpointById(id);
          await fs.write(path, { type: "file", body: "third" });
          const bodies: unknown[] = [];
          for (const { vid } of await fs.listVersionsById(id))
            bodies.push((await fs.readVersionById(id, vid))?.snapshot.body);
          expect(bodies).toHaveLength(2);
          expect(new Set(bodies)).toEqual(new Set(["first", "second"]));
        }
      } finally {
        await fs.dispose();
      }
    });

    test("restores content without moving the live inode", async () => {
      const fs = createBackend();
      try {
        await fs.init();
        await fs.mkdir("/Documents");
        const created = await fs.write("/Documents/a.txt", { type: "file", body: "a" });
        const version = requireFixture(
          await fs.checkpointById(created.id),
          "user-fs-conformance.test.ts:73: expected (await fs.checkpointById(created.id))",
        );
        await fs.writeById(created.id, { type: "file", body: "b" });
        await fs.renameById(created.id, { name: "b.txt" });
        const restored = await fs.restoreVersionById(created.id, version.vid);
        expect(restored.id).toBe(created.id);
        expect(restored.path).toBe("/Documents/b.txt");
        expect(restored.body).toBe("a");
        expect(await fs.listVersionsById(created.id)).toHaveLength(2);
      } finally {
        await fs.dispose();
      }
    });

    test("clobber purges the replaced inode and its versions", async () => {
      const fs = createBackend();
      try {
        await fs.init();
        await fs.mkdir("/A");
        const source = await fs.write("/A/source", { type: "file", body: "source" });
        const destination = await fs.write("/A/destination", {
          type: "file",
          body: "old",
        });
        await fs.checkpointById(destination.id);
        await fs.writeById(destination.id, { type: "file", body: "new" });
        expect(await fs.listVersionsById(destination.id)).toHaveLength(1);
        const moved = await fs.move("/A/source", "/A/destination", { overwrite: true });
        expect(moved.id).toBe(source.id);
        expect(await fs.statById(destination.id)).toBeNull();
        expect(await fs.listVersionsById(destination.id)).toEqual([]);
      } finally {
        await fs.dispose();
      }
    });

    test("a move or a rename never replaces another item unless it is told to", async () => {
      const fs = createBackend();
      const codeOf = (call: Promise<unknown>) =>
        call.then(
          () => "done",
          (error: unknown) => (error as { code?: unknown }).code,
        );
      try {
        await fs.init();
        await fs.mkdir("/A");
        const source = await fs.write("/A/source", { type: "file", body: "source" });
        const other = await fs.write("/A/other", { type: "file", body: "other" });
        expect(await codeOf(fs.move("/A/source", "/A/other"))).toBe("EEXIST");
        expect(await codeOf(fs.renameById(source.id, { name: "other" }))).toBe("EEXIST");
        expect((await fs.read("/A/source")).body).toBe("source");
        expect((await fs.read("/A/other")).body).toBe("other");
        expect((await fs.stat("/A/other"))?.id).toBe(other.id);
        // Its own name, spelled another way, is no other item's.
        expect((await fs.move("/A/source", "/A/Source")).id).toBe(source.id);
        expect((await fs.renameById(source.id, { name: "other", overwrite: true })).id).toBe(
          source.id,
        );
        expect((await fs.read("/A/other")).body).toBe("source");
      } finally {
        await fs.dispose();
      }
    });

    test("rejects invalid destination without changing the source", async () => {
      const fs = createBackend();
      try {
        await fs.init();
        await fs.mkdir("/A");
        const source = await fs.write("/A/source", { type: "file", body: "source" });
        {
          expect(fs.move("/A/source", "/missing/destination")).rejects.toThrow(
            "ENOENT: dst parent not found",
          );
          await Promise.resolve();
        }
        expect((await fs.stat("/A/source"))?.id).toBe(source.id);
      } finally {
        await fs.dispose();
      }
    });

    test("does not version metadata-only or opted-out writes", async () => {
      const fs = createBackend();
      try {
        await fs.init();
        const record = await fs.write("/file", { type: "file", body: "same" });
        await fs.patchById(record.id, { x: 12, y: 8 });
        expect(await fs.listVersionsById(record.id)).toEqual([]);
        await fs.writeById(record.id, {
          type: "file",
          body: "changed",
          versioning: false,
        });
        expect(await fs.listVersionsById(record.id)).toEqual([]);
      } finally {
        await fs.dispose();
      }
    });
  });
}
