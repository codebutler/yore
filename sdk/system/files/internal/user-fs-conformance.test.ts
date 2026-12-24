import { rejection } from "../../../std/testing/promise.ts";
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

    test("of two patches made at once, both stay", async () => {
      const fs = createBackend();
      try {
        await fs.init();
        const made = await fs.write("/Letter", { type: "file", blob: new Blob(["Dear"]), size: 4 });
        await Promise.all([
          fs.patch("/Letter", { macType: "TEXT" }),
          fs.patch("/Letter", { forks: { rsrc: new Blob(["styles"]) } }),
          fs.patch("/Letter", { x: 12 }),
        ]);
        const now = await fs.readById(made.id);
        expect(now).toMatchObject({ id: made.id, name: "Letter", macType: "TEXT", x: 12 });
        const forks = now.forks as Record<string, Blob>;
        expect(await forks.rsrc?.text()).toBe("styles");
        const refused = await rejection(fs.patch("/Nothing", { x: 1 }));
        expect(refused.message).toContain("ENOENT");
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

    test("removing a folder removes all that is in it, with its versions", async () => {
      const fs = createBackend();
      try {
        await fs.init();
        await fs.mkdir("/A");
        await fs.mkdir("/A/inner");
        await fs.mkdir("/B");
        const file = await fs.write("/A/inner/file", { type: "file", body: "one" });
        await fs.checkpointById(file.id);
        await fs.writeById(file.id, { type: "file", body: "two" });
        expect(await fs.listVersionsById(file.id)).toHaveLength(1);
        // What was moved out before stays, and so does its history.
        const moved = await fs.write("/A/inner/moved", { type: "file", body: "one" });
        await fs.checkpointById(moved.id);
        await fs.writeById(moved.id, { type: "file", body: "two" });
        await fs.move("/A/inner/moved", "/B/moved");
        const versions = (await fs.listVersionsById(moved.id)).length;
        const beside = await fs.write("/B/file", { type: "file", body: "beside" });
        await fs.remove("/A");
        expect(await fs.stat("/A")).toBeNull();
        expect(await fs.statById(file.id)).toBeNull();
        expect(await fs.listVersionsById(file.id)).toEqual([]);
        expect(await fs.listSessionsById(file.id)).toEqual([]);
        expect((await fs.readById(moved.id)).body).toBe("two");
        expect(await fs.listVersionsById(moved.id)).toHaveLength(versions);
        expect((await fs.statById(beside.id))?.path).toBe("/B/file");
        // A new folder of that name is empty.
        await fs.mkdir("/A");
        expect(await fs.list("/A")).toEqual([]);
        // By its id, and with a path of folders in it.
        await fs.mkdir("/B/deep");
        const deep = await fs.write("/B/deep/file", { type: "file", body: "deep" });
        await fs.removeById(requireFixture(await fs.stat("/B")).id);
        expect(await fs.statById(deep.id)).toBeNull();
        expect(await fs.statById(moved.id)).toBeNull();
      } finally {
        await fs.dispose();
      }
    });

    test("a folder is replaced only while it is empty", async () => {
      const fs = createBackend();
      try {
        await fs.init();
        await fs.mkdir("/A");
        const inside = await fs.write("/A/file", { type: "file", body: "old" });
        await fs.mkdir("/new");
        const next = await fs.write("/new/file", { type: "file", body: "new" });
        const codeOf = (call: Promise<unknown>) =>
          call.then(
            () => "done",
            (error: unknown) => (error as { code?: unknown }).code,
          );
        const taking = requireFixture(await fs.stat("/new"));
        expect(await codeOf(fs.move("/new", "/A", { overwrite: true }))).toBe("ENOTEMPTY");
        expect(await codeOf(fs.renameById(taking.id, { name: "A", overwrite: true }))).toBe(
          "ENOTEMPTY",
        );
        expect((await fs.statById(inside.id))?.path).toBe("/A/file");
        expect((await fs.statById(next.id))?.path).toBe("/new/file");
        // Nor one that holds nothing but what is to replace it.
        await fs.move("/A/file", "/kept");
        await fs.mkdir("/A/A");
        const own = await fs.write("/A/A/own", { type: "file", body: "own" });
        expect(await codeOf(fs.move("/A/A", "/A", { overwrite: true }))).toBe("ENOTEMPTY");
        expect((await fs.statById(own.id))?.path).toBe("/A/A/own");
        await fs.remove("/A/A");
        await fs.move("/new", "/A", { overwrite: true });
        expect((await fs.statById(next.id))?.path).toBe("/A/file");
        expect((await fs.stat("/A"))?.id).toBe(taking.id);
        expect((await fs.read("/kept")).body).toBe("old");
      } finally {
        await fs.dispose();
      }
    });

    test("no write makes a file of a folder", async () => {
      const fs = createBackend();
      try {
        await fs.init();
        const folder = await fs.mkdir("/A");
        const codeOf = (call: Promise<unknown>) =>
          call.then(
            () => "done",
            (error: unknown) => (error as { code?: unknown }).code,
          );
        const file = { type: "file", body: "text" };
        expect(await codeOf(fs.write("/A", file))).toBe("EISDIR");
        const inside = await fs.write("/A/file", file);
        expect(await codeOf(fs.write("/A", file))).toBe("EISDIR");
        expect(await codeOf(fs.writeById(folder.id, file))).toBe("EISDIR");
        expect(await codeOf(fs.patch("/A", file))).toBe("EISDIR");
        expect(await codeOf(fs.patchById(folder.id, file))).toBe("EISDIR");
        expect(await codeOf(fs.write("/", file))).toBe("EISDIR");
        // What a folder says of itself is still written.
        await fs.patchById(folder.id, { icon: "px-star" });
        expect(await fs.stat("/A")).toMatchObject({
          id: folder.id,
          type: "folder",
          icon: "px-star",
        });
        expect((await fs.statById(inside.id))?.path).toBe("/A/file");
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

    test("a file that is only put in another form keeps no version of the old one", async () => {
      const fs = createBackend();
      try {
        await fs.init();
        const file = await fs.write("/file", { type: "file", body: "plain" });
        const rewords = { modifiedAt: file.modifiedAt };
        await fs.writeById(file.id, { type: "file", body: "sealed" }, { rewords });
        expect((await fs.readById(file.id)).body).toBe("sealed");
        expect(await fs.listVersionsById(file.id)).toEqual([]);
        // The next version kept is of the new form.
        await fs.checkpointById(file.id);
        const [kept] = await fs.listVersionsById(file.id);
        expect((await fs.readVersionById(file.id, requireFixture(kept).vid))?.snapshot.body).toBe(
          "sealed",
        );
        // Not over what the writer has not read.
        const refused = await fs
          .writeById(file.id, { type: "file", body: "old" }, { rewords: { modifiedAt: -1 } })
          .then(
            () => null,
            (error: unknown) => (error as { code?: unknown }).code,
          );
        expect(refused).toBe("ECHANGED");
        expect((await fs.readById(file.id)).body).toBe("sealed");
      } finally {
        await fs.dispose();
      }
    });

    test("a window's save over another program's change is kept, and waits for an answer", async () => {
      const fs = createBackend();
      // (Times are what tells one state from another.)
      const later = () => new Promise((done) => setTimeout(done, 3));
      const bodies = async (id: string) => {
        const rows = await fs.listVersionsById(id);
        const kept = await Promise.all(rows.map(({ vid }) => fs.readVersionById(id, vid)));
        return kept.map((version) => version?.snapshot.body);
      };
      const codeOf = (asked: Promise<unknown>) =>
        asked.then(
          () => null,
          (error: unknown) => (error as { code?: unknown }).code,
        );
      try {
        await fs.init();
        const { id, ...file } = await fs.write("/file", { type: "file", body: "start" });
        const text = (body: string) => ({ type: "file", body });
        const window = { sessionFor: () => "a window" };
        await later();
        await fs.write("/file", text("theirs"));
        const theirs = await fs.readById(id);

        // Refused, and kept in the same breath; a later one takes its place.
        const read = { ...window, base: file };
        expect(await codeOf(fs.writeById(id, text("mine 1"), read))).toBe("ECHANGED");
        expect(await bodies(id)).toContain("mine 1");
        expect(await codeOf(fs.patchById(id, { body: "mine 2" }, read))).toBe("ECHANGED");
        await fs.writeById(id, text("mine 3"), { ...window, answer: "open" });
        expect((await bodies(id)).filter((body) => String(body).startsWith("mine"))).toEqual([
          "mine 3",
        ]);
        // What is no content is no save of it.
        await fs.patchById(id, { x: 3 }, read);
        expect((await fs.readById(id)).body).toBe("theirs");

        // Theirs stays: the file is as it was, and mine a version of it.
        const before = await fs.readById(id);
        const left = await fs.writeById(id, text("mine"), { ...window, answer: "theirs" });
        expect([left.modifiedAt, (await fs.readById(id)).body]).toEqual([
          before.modifiedAt,
          "theirs",
        ]);
        expect((await bodies(id)).filter((body) => String(body).startsWith("mine"))).toEqual([
          "mine",
        ]);

        // Mine stays: theirs is a version, however lately it was written, and
        // what was kept meanwhile is the file now.
        await later();
        await fs.write("/file", text("theirs, later"));
        const again = { ...window, base: theirs };
        expect(await codeOf(fs.writeById(id, text("wanted"), again))).toBe("ECHANGED");
        await fs.patchById(id, { body: "wanted" }, { ...window, answer: "mine" });
        expect((await fs.readById(id)).body).toBe("wanted");
        expect(await bodies(id)).toContain("theirs, later");
        expect(await bodies(id)).not.toContain("wanted");

        // Another window's save is the user's own, not another program's.
        const seen = await fs.readById(id);
        await later();
        await fs.writeById(id, text("from another window"), window);
        expect(
          await codeOf(fs.writeById(id, text("and from this"), { ...window, base: seen })),
        ).toBeNull();

        // But where that window had another program's text before it, this one
        // has not seen that.
        const old = await fs.readById(id);
        await later();
        const base = await fs.write("/file", text("theirs, unseen"));
        await later();
        await fs.writeById(id, text("theirs, and more"), { ...window, base });
        expect(
          await codeOf(fs.writeById(id, text("without theirs"), { ...window, base: old })),
        ).toBe("ECHANGED");
      } finally {
        await fs.dispose();
      }
    });

    test("a program's late save never goes over what was saved meanwhile", async () => {
      const fs = createBackend();
      const later = () => new Promise((done) => setTimeout(done, 3));
      const codeOf = (asked: Promise<unknown>) =>
        asked.then(
          () => null,
          (error: unknown) => (error as { code?: unknown }).code,
        );
      try {
        await fs.init();
        const read = await fs.write("/file", { type: "file", body: "start" });
        const late = (file: { modifiedAt: number }) => ({
          base: { modifiedAt: file.modifiedAt, isProgram: true },
        });

        // Its first try failed. A new name, place or icon changes no content.
        await later();
        await fs.patchById(read.id, { x: 3 });
        await fs.move("/file", "/letter");
        await fs.patchById(read.id, { body: "late" }, late(read));
        const saved = await fs.readById(read.id);
        expect(saved.body).toBe("late");

        // Another program's, or what the user saved in a window: both stay, and
        // the bytes that were refused are the caller's to keep.
        for (const [body, by] of [
          ["another program's", {}],
          ["a window's", { sessionFor: () => "a window" }],
        ] as const) {
          const before = await fs.readById(read.id);
          await later();
          await fs.patchById(read.id, { body }, by);
          const kept = (await fs.listVersionsById(read.id)).length;
          const write = { type: "file", body: "too late" };
          expect(await codeOf(fs.patchById(read.id, write, late(before)))).toBe("ECHANGED");
          expect(await codeOf(fs.writeById(read.id, write, late(before)))).toBe("ECHANGED");
          expect((await fs.readById(read.id)).body).toBe(body);
          expect((await fs.listVersionsById(read.id)).length).toBe(kept);
        }
        // What is no content is no save of it; and one read again may be saved.
        await fs.patchById(read.id, { x: 5 }, late(read));
        await fs.patchById(read.id, { body: "seen" }, late(await fs.readById(read.id)));
        expect(await fs.readById(read.id)).toMatchObject({ body: "seen", x: 5 });

        // Of a file that keeps no versions too.
        const plain = await fs.write("/plain", { type: "file", body: "start", versioning: false });
        await later();
        await fs.patchById(plain.id, { body: "newer" });
        expect(await codeOf(fs.patchById(plain.id, { body: "too late" }, late(plain)))).toBe(
          "ECHANGED",
        );
        expect((await fs.readById(plain.id)).body).toBe("newer");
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
