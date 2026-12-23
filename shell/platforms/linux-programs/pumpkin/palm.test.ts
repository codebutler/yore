import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DESKTOP, HANDHELD, install, installName, isPalmFile, startScript } from "./palm.ts";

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
  expect(startScript(HANDHELD, { scale: "2" })).toMatch(/mode = 2,\n {2}dia = true[^]*xfactor = 2/);
});

test("PumpkinOS takes the name a program is installed under", () => {
  expect(installName("/home/ann/100%..fun.prc")).toBe("100__fun.prc");
  expect(installName("/home/ann/.hidden.prc")).toBe("_.hidden.prc");
});

test("only what is a Palm file is installed", async () => {
  expect(isPalmFile(program())).toBe(true);
  expect(isPalmFile(program("\0\0\0\0"))).toBe(false);
  expect(isPalmFile(new TextEncoder().encode("a text".repeat(40)))).toBe(false);
  const folder = await mkdtemp(join(tmpdir(), "palm-"));
  try {
    await writeFile(join(folder, "Vexed.prc"), program());
    await writeFile(join(folder, "notes.prc"), "a text".repeat(40));
    await install(folder, join(folder, "Vexed.prc"));
    expect(install(folder, join(folder, "notes.prc"))).rejects.toThrow("no Palm program");
    expect(await readdir(join(folder, "app_install"))).toEqual(["Vexed.prc"]);
  } finally {
    await rm(folder, { recursive: true });
  }
});
