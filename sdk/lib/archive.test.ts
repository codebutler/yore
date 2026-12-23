import { expect, test } from "bun:test";
import { open } from "./archive.ts";

/** A tar with one file. */
function tar(name: string, text: string): Blob {
  const header = new Uint8Array(512);
  const put = (at: number, value: string) => {
    header.set(new TextEncoder().encode(value), at);
  };
  put(0, name);
  put(100, "0000644\0");
  put(124, `${text.length.toString(8).padStart(11, "0")}\0`);
  put(136, "00000000000\0");
  put(148, "        ");
  put(156, "0");
  put(257, "ustar\x0000");
  const sum = header.reduce((total, byte) => total + byte, 0);
  put(148, `${sum.toString(8).padStart(6, "0")}\0 `);
  return new Blob([header, text.padEnd(512, "\0"), new Uint8Array(1024)]);
}

test("an archive's files are listed and read by libarchive's worker", async () => {
  const archive = await open(tar("in/hello.txt", "hi there"));
  try {
    const entries = await archive.entries();
    expect(entries.map(({ path, size }) => ({ path, size }))).toEqual([
      { path: "in/hello.txt", size: 8 },
    ]);
    expect(new TextDecoder().decode(await archive.read("in/hello.txt"))).toBe("hi there");
  } finally {
    archive.close();
  }
}, 30_000);
