import { expect, test } from "bun:test";
import {
  bindClipboardHost,
  readClipboardText,
  writeClipboardText,
  installPortableLinkClipboard,
} from "./clipboard.ts";

test("clipboard calls reach the actual host and stale disposal cannot release its replacement", async () => {
  let value: string | null = null;
  const host = {
    readText: async () => value,
    writeText: async (text: string) => {
      value = text;
      return true;
    },
  };
  const release = bindClipboardHost(host);
  try {
    expect(() => bindClipboardHost(host)).toThrow("already bound");
    expect(await writeClipboardText("help://wren")).toBe(true);
    expect(await readClipboardText()).toBe("help://wren");
    release();
    const replacement = bindClipboardHost(host);
    try {
      release();
      expect(await readClipboardText()).toBe("help://wren");
    } finally {
      replacement();
    }
  } finally {
    release();
  }
  const failed = bindClipboardHost({
    readText: async () => {
      throw new Error("OS read refused");
    },
    writeText: async () => false,
  });
  try {
    expect(await writeClipboardText("text")).toBe(false);
    expect(await readClipboardText()).toBeNull();
  } finally {
    failed();
  }
});

test("DOM selection clipboard realization does not fabricate retained selection events", () => {
  let copied = false;
  const stop = installPortableLinkClipboard({
    isInternal: () => true,
    toExternal: (text) => text,
    fromExternal: (text) => text,
    onCopied: () => {
      copied = true;
    },
  });
  stop();
  stop();
  expect(copied).toBe(false);
});
