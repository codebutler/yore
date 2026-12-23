import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseAppleDouble } from "../../../../sdk/system/files/classic-mac.ts";
import { buildMacBinary } from "../../../../sdk/system/files/internal/plugins/classic-mac/macbinary.ts";
import { copyMacFile, macFileIn, writeMacFile } from "./mac-files.ts";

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

test("a Mac file is two on the disk, and stays two when it is copied", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mac-files-"));
  try {
    const file = macFileIn("lode.bin", packed("APPL", "Lode"));
    if (file.kind !== "file") throw new Error("no file");
    const first = await writeMacFile(folder, file);
    const second = await writeMacFile(folder, file);
    expect([first, second]).toEqual([join(folder, "Lode"), join(folder, "Lode 2")]);
    expect(await readFile(first, "utf8")).toBe("data");
    const double = parseAppleDouble(new Uint8Array(await readFile(join(folder, "%Lode"))));
    expect(double?.macType).toBe("APPL");
    expect(new TextDecoder().decode(double?.rsrc)).toBe("fork");

    await writeFile(join(folder, "Other"), "data");
    await writeFile(join(folder, "._Other"), "beside");
    await copyMacFile(join(folder, "Other"), join(folder, "to"));
    expect((await readdir(join(folder, "to"))).sort()).toEqual(["%Other", "Other"]);
  } finally {
    await rm(folder, { recursive: true });
  }
});
