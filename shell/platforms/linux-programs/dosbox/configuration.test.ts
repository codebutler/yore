import { expect, test } from "bun:test";
import { configuration, dosName } from "./configuration.ts";

test("DOS has its own names for long ones", () => {
  expect(dosName("keen4e.exe")).toBe("KEEN4E.EXE");
  expect(dosName("Commander Keen.exe")).toBe("COMMAN~1.EXE");
  expect(dosName("My.Old.Game.exe")).toBe("MY~1.EXE");
  const beside = ["commander one", "Commander Two", "comma"];
  expect(dosName("Commander Two", beside)).toBe("COMMAN~2");
});

test("a program has its folder for a disk, and can make no other", () => {
  const said = configuration({
    program: ["BIN", "KEEN.EXE"],
    values: { arguments: "/nosound\nmount d /", machine: "ega", memory: "9999" },
  }).split("\n");
  const at = said.indexOf("[autoexec]");
  expect(said.slice(at + 1, -1)).toEqual([
    "@echo off",
    "mount c /disk",
    "config -securemode",
    "c:",
    "cd BIN",
    "KEEN.EXE /nosound mount d /",
    "exit",
  ]);
  expect(said).toContain("machine=ega");
  // Nothing that is not on the list gets into the file.
  expect(said).toContain("memsize=16");
});

test("a prompt stays, and a batch file comes back to end it", () => {
  expect(configuration({ values: {} })).not.toContain("exit");
  expect(configuration({ program: ["GO.BAT"], values: {} })).toContain("call GO.BAT\nexit");
});
