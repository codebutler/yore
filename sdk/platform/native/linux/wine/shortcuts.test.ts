import { expect, test } from "bun:test";
import { parseShortcut } from "./shortcuts.ts";

const bytes = (text: string) => [...new TextEncoder().encode(text)];
const words = (text: string) => bytes(text).flatMap((byte) => [byte, 0]);
const u32 = (value: number) => [0, 8, 16, 24].map((shift) => (value >>> shift) & 0xff);

/** A shortcut as Wine's IShellLink writes one. */
function shortcut(target: string, icon: string): Uint8Array {
  const header = Array.from({ length: 0x4c }, () => 0);
  header.splice(0, 4, ...u32(0x4c));
  // An id list, link info, a folder, an icon; in Unicode.
  header.splice(20, 4, ...u32(0x01 | 0x02 | 0x10 | 0x40 | 0x80));
  const ids = [4, 0, 9, 9, 0, 0];
  const base = [...bytes(target), 0];
  const info = [...u32(0x1c + base.length + 1), ...u32(0x1c), ...u32(1), ...u32(0x1c)];
  info.push(...u32(0x1c), ...u32(0), ...u32(0x1c + base.length), ...base, 0);
  const text = (value: string) => [value.length, 0, ...words(value)];
  return new Uint8Array([...header, ...ids, ...info, ...text("C:\\Games"), ...text(icon)]);
}

test("a shortcut says what it starts and where its picture is", () => {
  const target = "C:\\Program Files\\7-Zip\\7zFM.exe";
  expect(parseShortcut(shortcut(target, "C:\\a.ico"))).toEqual({ target, icon: "C:\\a.ico" });
});

test("what is cut short or no shortcut at all is none", () => {
  const whole = shortcut("C:\\a.exe", "");
  expect(parseShortcut(whole.subarray(0, 90))).toBeNull();
  expect(parseShortcut(new TextEncoder().encode("[InternetShortcut]\nURL=x"))).toBeNull();
  expect(parseShortcut(new Uint8Array(0))).toBeNull();
});
