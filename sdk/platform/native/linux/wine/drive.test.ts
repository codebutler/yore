import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codeFiles } from "./code-files.ts";
import {
  driveParts,
  dropCopies,
  onDrive,
  registryText,
  setUpDrive,
  withIniValue,
} from "./drive.ts";

let top = "";
beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), "yore-drive-"));
});
afterEach(() => {
  rmSync(top, { recursive: true });
});
function put(path: string, text = "") {
  mkdirSync(join(top, path, ".."), { recursive: true });
  writeFileSync(join(top, path), text);
}

test("a path on drive C: is found whatever its letters, in the changes first", async () => {
  put("base/drive_c/Program Files/Tool/tool.exe", "old");
  put("changes/drive_c/Program Files/Tool/TOOL.EXE", "new");
  put("base/drive_c/windows/notepad.exe");
  const drives = [join(top, "changes"), join(top, "base")];
  const at = (path: string) => onDrive(drives, driveParts(path) ?? []);
  const tool = await at("c:\\PROGRAM FILES\\tool\\Tool.exe");
  expect(readFileSync(tool ?? "", "utf8")).toBe("new");
  expect(await at("C:\\Windows\\Notepad.EXE")).toBe(join(top, "base/drive_c/windows/notepad.exe"));
  expect(await at("C:\\none.exe")).toBeNull();
  expect(driveParts("D:\\a.exe")).toBeNull();
  expect(driveParts("C:\\a\\..\\..\\b")).toBeNull();
});

test("a link a program made is not followed", async () => {
  put("secret/key", "mine");
  put("changes/drive_c/a.txt");
  symlinkSync(join(top, "secret"), join(top, "changes/drive_c/games"));
  expect(await onDrive([join(top, "changes")], ["games", "key"])).toBeNull();
});

test("an INI value is changed where it is, or added to its section", () => {
  const text = "[one]\r\na=1\r\n[Two]\r\nb=2\r\n";
  expect(withIniValue(text, "ONE", "A", 5)).toBe("[one]\r\nA=5\r\n[Two]\r\nb=2\r\n");
  expect(withIniValue(text, "one", "c", 3)).toBe("[one]\r\na=1\r\nc=3\r\n[Two]\r\nb=2\r\n");
  expect(withIniValue("", "intl", "x", -1)).toBe("[intl]\r\nx=-1\r\n");
});

test("registry values are written as regedit reads them", () => {
  const text = registryText([
    { key: "HKCU\\Software\\A", name: "Text", type: 1, data: 'C:\\a "b"' },
    { key: "HKLM\\Software\\B", name: "Number", type: 4, data: 255 },
    { key: "HKLM\\Software\\B", name: "Bytes", type: 3, data: [1, 171] },
    { key: "HKCU\\Software\\Empty" },
  ]);
  expect(text).toContain('[HKEY_CURRENT_USER\\Software\\A]\r\n"Text"="C:\\\\a \\"b\\""');
  expect(text).toContain('[HKEY_LOCAL_MACHINE\\Software\\B]\r\n"Number"=dword:000000ff');
  expect(text).toContain('"Bytes"=hex(3):01,ab');
  expect(text).toContain("[HKEY_CURRENT_USER\\Software\\Empty]\r\n\r\n".trimEnd());
});

test("a new drive gets the program's files, and INI values over the base's", async () => {
  put("base/drive_c/windows/win.ini", "[fonts]\r\n");
  put("base/drive_c/Program Files/x");
  const [changes, base] = [join(top, "changes"), join(top, "base")];
  const hasRegistry = await setUpDrive(changes, base, "/folder", {
    files: [{ from: "data/a.dat", to: "c:\\program files\\Game\\a.dat" }],
    ini: [
      { file: "win.ini", section: "game", key: "x", value: 1 },
      { file: "WIN.INI", section: "Intl", key: "iDate", value: 2 },
    ],
    version: "nt40",
  });
  expect(hasRegistry).toBe(true);
  expect(readlinkSync(join(changes, "drive_c/Program Files/Game/a.dat"))).toBe(
    "/folder/data/a.dat",
  );
  const ini = readFileSync(join(changes, "drive_c/windows/win.ini"), "utf8");
  expect(ini).toBe("[fonts]\r\n[game]\r\nx=1\r\n");
  const registry = readFileSync(join(changes, "drive_c/windows/temp/yore-setup.reg"), "utf16le");
  expect(registry).toContain('"Version"="nt40"');
  // Wine reads that section from the registry.
  expect(registry).toContain('[HKEY_CURRENT_USER\\Control Panel\\International]\r\n"iDate"="2"');
});

test("copies of the base's files go, what differs stays", async () => {
  put("base/windows/a.dll", "same");
  put("changes/windows/a.dll", "same");
  put("base/windows/b.dll", "one");
  put("changes/windows/b.dll", "two");
  put("changes/windows/c.dll", "own");
  await dropCopies(join(top, "changes"), join(top, "base"));
  expect(existsSync(join(top, "changes/windows/a.dll"))).toBe(false);
  expect(readFileSync(join(top, "changes/windows/b.dll"), "utf8")).toBe("two");
  expect(existsSync(join(top, "changes/windows/c.dll"))).toBe(true);
});

test("the code beside a program is known by its content, not its name", async () => {
  put("tool/setup.exe", "MZ1");
  put("tool/readme.txt", "hello");
  put("tool/data.bin", "MZ2");
  put("tool/sub/plugin.dll", "MZ3");
  const paths = async (deep: boolean) =>
    (await codeFiles(join(top, "tool/setup.exe"), deep)).map(({ path }) => path).sort();
  expect(await paths(false)).toEqual(["", "data.bin"]);
  expect(await paths(true)).toEqual(["", "data.bin", "sub/plugin.dll"]);
});
