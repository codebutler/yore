import { expect, test } from "bun:test";
import { bindClipboardHost } from "../../platform/clipboard.ts";
import { readClipboardForGuest } from "./clipboard.ts";

test("a guest is given what was copied, and never a password", async () => {
  let secret = false;
  const release = bindClipboardHost({
    readText: () => Promise.resolve("hello"),
    writeText: () => Promise.resolve(true),
    readImage: () => Promise.resolve(null),
    writeImage: () => Promise.resolve(true),
    holdsSecret: () => Promise.resolve(secret),
  });
  try {
    expect(await readClipboardForGuest()).toBe("hello");
    secret = true;
    expect(await readClipboardForGuest()).toBeNull();
  } finally {
    release();
  }
});
