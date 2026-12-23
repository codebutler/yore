import { expect, test } from "bun:test";
import { ninePVfs, type NinePFiles } from "./ninep-vfs.ts";

test("nothing is removed soon after a guest's file could not be kept", async () => {
  let full = true;
  let now = 0;
  const removed: string[] = [];
  const save = () => (full ? Promise.reject(new Error("full")) : Promise.resolve());
  const files: NinePFiles = {
    stat: () => Promise.resolve(null),
    list: () => Promise.resolve([]),
    readBlob: () => Promise.resolve(new Blob()),
    write: (_path, record) => (record.blob?.size ? save() : Promise.resolve()),
    mkdir: () => Promise.resolve(),
    move: () => Promise.resolve(),
    remove: (path) => Promise.resolve(removed.push(path)),
    openWrite: () =>
      Promise.resolve({
        size: 0,
        write: () => Promise.resolve(),
        truncate: () => Promise.resolve(),
        flush: save,
        close: save,
      }),
  };
  const vfs = ninePVfs(files, () => now);
  const remove = async (path: string) => {
    removed.length = 0;
    await Promise.resolve(vfs.remove(path)).catch(() => {});
    return removed.length === 1;
  };
  const options = { append: false, versioning: false, deferPersistence: true } as const;
  const writer = await vfs.openWrite?.("/there/a", options);
  if (!writer) throw new Error("no writer");
  expect(await remove("/here/a")).toBe(true);
  expect(
    await writer.close().then(
      () => "kept",
      () => "not kept",
    ),
  ).toBe("not kept");
  expect(await remove("/here/a")).toBe(false);
  expect(await remove("/here/b")).toBe(false); // the next of a folder
  // Nor does it take another's place.
  expect(await Promise.resolve(vfs.move("/there/a", "/there/old")).catch(() => "no")).toBe("no");
  // Kept after all.
  full = false;
  await writer.close();
  expect(await remove("/here/a")).toBe(true);
  // Written whole, as a file changed in its middle is.
  full = true;
  const whole = { type: "file", blob: new Blob(["x"]) };
  expect(await Promise.resolve(vfs.write("/there/b", whole)).catch(() => "no")).toBe("no");
  expect(await remove("/here/b")).toBe(false);
  expect(await remove("/there/b")).toBe(true); // the file itself
  expect(await remove("/here/b")).toBe(true);
  // Nor for good.
  await Promise.resolve(vfs.write("/there/c", whole)).catch(() => {});
  now += 50_000;
  expect(await remove("/here/c")).toBe(false);
  now += 61_000;
  expect(await remove("/here/c")).toBe(true);
});
