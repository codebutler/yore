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
    disk: "/home/a/Games/Keen",
    program: ["BIN", "KEEN.EXE"],
    values: { arguments: "/nosound\nmount d /", machine: "ega", memory: "9999" },
  }).split("\n");
  const at = said.indexOf("[autoexec]");
  expect(said.slice(at + 1, -1)).toEqual([
    "@echo off",
    'mount c "/home/a/Games/Keen"',
    "config -securemode",
    "c:",
    "cd BIN",
    "KEEN.EXE /nosound mount d /",
    "exit",
  ]);
  expect(said).toContain("machine=ega");
  // Nothing that is not on the list gets into the file.
  expect(said).toContain("memsize=16");
  expect(() => configuration({ disk: '/a"\nmount d /', values: {} })).toThrow("cannot open");
});

test("a prompt stays, and a batch file comes back to end it", () => {
  expect(configuration({ disk: "/a", values: {} })).not.toContain("exit");
  expect(configuration({ disk: "/a", program: ["GO.BAT"], values: {} })).toContain(
    "call GO.BAT\nexit",
  );
});
