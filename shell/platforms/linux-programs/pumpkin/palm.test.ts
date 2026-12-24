import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DESKTOP,
  HANDHELD,
  install,
  installName,
  isPalmFile,
  openPalmFolder,
  palmFolder,
  startScript,
} from "./palm.ts";

function program(type = "appl"): Uint8Array {
  const bytes = new Uint8Array(100);
  bytes.set(new TextEncoder().encode("Vexed"));
  bytes.set(new TextEncoder().encode(`${type}Vexd`), 60);
  return bytes;
}

test("the script holds numbers, whatever the settings hold", () => {
  expect(startScript(DESKTOP, {})).toMatch(/mode = 0,\n {2}width = 800,\n {2}height = 600/);
  expect(startScript(DESKTOP, { screen: "large" })).toContain("width = 1280");
  expect(startScript(DESKTOP, { screen: "constructor", scale: "9 os.exit()" })).toMatch(
    /width = 800,[^]*xfactor = 1,/,
  );
  expect(startScript(HANDHELD, { scale: "2" })).toMatch(/mode = 1,\n {2}dia = true[^]*xfactor = 2/);
});

test("PumpkinOS takes the name a program is installed under", () => {
  expect(installName("/home/ann/100%..fun.prc")).toBe("100__fun.prc");
  expect(installName("/home/ann/.hidden.prc")).toBe("_.hidden.prc");
});

test("a Palm file is known by its first bytes", () => {
  expect(isPalmFile(program())).toBe(true);
  expect(isPalmFile(program("\0\0\0\0"))).toBe(false);
  expect(isPalmFile(new TextEncoder().encode("a text".repeat(40)))).toBe(false);
});

async function inFolder(work: (folder: string) => Promise<void>) {
  const folder = realpathSync(await mkdtemp(join(tmpdir(), "palm-")));
  try {
    await work(folder);
  } finally {
    await rm(folder, { recursive: true });
  }
}

// An open folder is asked where it is through /proc.
const linux = test.if(process.platform === "linux");

linux("only what is a Palm file is installed, and all of it or nothing", () =>
  inFolder(async (folder) => {
    const [vexed, notes] = [join(folder, "Vexed.prc"), join(folder, "notes.prc")];
    await writeFile(vexed, program());
    await writeFile(notes, "a text".repeat(40));
    expect(install(folder, [vexed, notes])).rejects.toThrow("not a Palm program");
    await install(folder, [vexed]);
    const [batch = "", ...rest] = await readdir(join(folder, "coming"));
    expect(rest).toEqual([]);
    expect(await readdir(join(folder, "coming", batch))).toEqual(["Vexed.prc"]);
  }),
);

linux("a Palm that puts links in its folder leads nobody out of it", () =>
  inFolder(async (folder) => {
    const outside = join(folder, "outside");
    await mkdir(outside);
    await openPalmFolder(folder);
    // Where a program was installed to, and what was written down, before.
    for (const name of ["app_install", "coming", ".system-version", ".starter-apps-seeded"])
      await symlink(outside, join(palmFolder(folder), name));
    await writeFile(join(folder, "Vexed.prc"), program());
    await install(folder, [join(folder, "Vexed.prc")]);
    await openPalmFolder(folder);
    expect(await readdir(outside)).toEqual([]);
  }),
);

linux("the files of the browser's Palm are the Palm's", () =>
  inFolder(async (folder) => {
    await mkdir(join(folder, "app_storage/Vexd"), { recursive: true });
    await openPalmFolder(folder);
    expect(await readdir(join(palmFolder(folder), "app_storage"))).toEqual(["Vexd"]);
  }),
);
