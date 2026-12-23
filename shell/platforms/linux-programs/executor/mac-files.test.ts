import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseAppleDouble } from "../../../../sdk/system/files/classic-mac.ts";
import { buildMacBinary } from "../../../../sdk/system/files/internal/plugins/classic-mac/macbinary.ts";
import { makeFolder } from "./held-files.ts";
import { copyImage, copyMacFile, macFileIn, writeMacFile, type MacDisk } from "./mac-files.ts";

const text = (value: string) => new TextEncoder().encode(value);
const packed = (type: string, name = "Lode/Runner") =>
  buildMacBinary({ name, type, creator: "LODE", data: text("data"), rsrc: text("fork") });

test("a file is known by what it holds, and else by its name", () => {
  const file = macFileIn("lode.bin", packed("APPL"));
  expect(file.kind === "file" && [file.name, file.fork.macType, file.fork.macCreator]).toEqual([
    "Lode:Runner",
    "APPL",
    "LODE",
  ]);
  expect(macFileIn("lode.bin", packed("SIT!")).kind).toBe("archive");
  expect(macFileIn("Lode.sit", text("SIT!")).kind).toBe("archive");
  expect(macFileIn("Lode.hqx", text("(This file")).kind).toBe("archive");
  expect(macFileIn("disk.dsk", new Uint8Array(2048)).kind).toBe("image");
  expect(macFileIn("notes.txt", text("hello")).kind).toBe("plain");
});

async function onDisk(work: (disk: MacDisk, folder: string) => Promise<void>) {
  const folder = realpathSync(await mkdtemp(join(tmpdir(), "mac-files-")));
  const disk = { disk: join(folder, "Mac"), coming: join(folder, "Coming") };
  await mkdir(disk.disk);
  try {
    await work(disk, folder);
  } finally {
    await rm(folder, { recursive: true });
  }
}

// An open folder is asked where it is through /proc.
const linux = test.if(process.platform === "linux");

linux("a Mac file is two on the disk, and stays two when it is copied", () =>
  onDisk(async (disk, folder) => {
    const file = macFileIn("lode.bin", packed("APPL", "Lode"));
    if (file.kind !== "file") throw new Error("no file");
    const first = await writeMacFile(disk, file);
    const second = await writeMacFile(disk, file);
    expect([first, second]).toEqual([join(disk.disk, "Lode"), join(disk.disk, "Lode 2")]);
    expect(await readFile(first, "utf8")).toBe("data");
    const double = parseAppleDouble(new Uint8Array(await readFile(join(disk.disk, "%Lode"))));
    expect(double?.macType).toBe("APPL");
    expect(new TextDecoder().decode(double?.rsrc)).toBe("fork");

    await writeFile(join(folder, "Other"), "data");
    await writeFile(join(folder, "._Other"), "beside");
    await copyMacFile(join(folder, "Other"), disk);
    expect((await readdir(disk.disk)).filter((name) => name.includes("Other")).sort()).toEqual([
      "%Other",
      "Other",
    ]);
    expect(await readdir(disk.coming)).toEqual([]);
  }),
);

linux("a link a Mac left on its disk leads nothing out of it", () =>
  onDisk(async (disk, folder) => {
    const outside = join(folder, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "secret"), "secret");
    await writeFile(join(folder, "Other"), "data");
    // One for the name itself, for its other part, and for the images' folder.
    await symlink(join(outside, "new"), join(disk.disk, "Other"));
    await symlink(join(outside, "secret"), join(disk.disk, "%Other 2"));
    await symlink(outside, join(disk.disk, "Disks"));
    expect(await copyMacFile(join(folder, "Other"), disk)).toBe(join(disk.disk, "Other 2"));
    expect(copyImage(join(folder, "Other"), disk)).rejects.toThrow();
    expect(makeFolder(join(disk.disk, "Disks/deep"))).rejects.toThrow("link");
    // And what is behind one is not brought in.
    expect(copyMacFile(join(disk.disk, "Disks/secret"), disk)).rejects.toThrow("link");
    expect(await readdir(outside)).toEqual(["secret"]);
    expect(await readFile(join(outside, "secret"), "utf8")).toBe("secret");
  }),
);
