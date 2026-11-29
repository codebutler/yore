import { fixturePromise } from "../std/testing/promise.ts";
import { expect, test } from "bun:test";
import {
  bindClipboardHost,
  readClipboardRich,
  readClipboardText,
  writeClipboardText,
  installPortableLinkClipboard,
  prepareCopiedText,
  prepareCopiedRichText,
  preparePastedText,
  readClipboardImage,
  writeClipboardImage,
} from "./clipboard.ts";

test("clipboard calls reach the actual host and stale disposal cannot release its replacement", async () => {
  let value: string | null = null;
  const host = {
    readImage: () => fixturePromise(() => new Uint8Array([1, 2, 3])),
    writeImage: (png: Uint8Array) => fixturePromise(() => png.length > 0),
    readText: () => fixturePromise(() => value),
    writeText: (text: string) => {
      return fixturePromise(() => {
        value = text;
        return true;
      });
    },
  };
  const release = bindClipboardHost(host);
  try {
    expect(() => bindClipboardHost(host)).toThrow("already bound");
    expect(await readClipboardImage()).toEqual(new Uint8Array([1, 2, 3]));
    expect(await writeClipboardImage(new Uint8Array([1]))).toBe(true);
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
    readText: () => fixturePromise(() => null),
    readImage: () => fixturePromise(() => null),
    writeImage: () => fixturePromise(() => false),
    writeText: () => fixturePromise(() => false),
  });
  try {
    expect(await writeClipboardText("text")).toBe(false);
    expect(await readClipboardText()).toBeNull();
    // A host that reads text only, and gives none, has nothing to paste.
    expect(await readClipboardRich()).toBeNull();
  } finally {
    failed();
  }
  // A text-only host gives its text and no html.
  const plain = bindClipboardHost({
    readText: () => fixturePromise(() => "beta"),
    readImage: () => fixturePromise(() => null),
    writeImage: () => fixturePromise(() => false),
    writeText: () => fixturePromise(() => true),
  });
  try {
    expect(await readClipboardRich()).toEqual({ text: "beta", html: "" });
  } finally {
    plain();
  }
  // A rich host is asked ONCE for both forms, never its readText too.
  const reads: string[] = [];
  const rich = bindClipboardHost({
    readText: () => {
      return fixturePromise(() => {
        reads.push("text");
        return "beta";
      });
    },
    readRich: () => {
      return fixturePromise(() => {
        reads.push("rich");
        return { text: "beta", html: "<b>beta</b>" };
      });
    },
    readImage: () => fixturePromise(() => null),
    writeImage: () => fixturePromise(() => false),
    writeText: () => fixturePromise(() => true),
  });
  try {
    expect(await readClipboardRich()).toEqual({ text: "beta", html: "<b>beta</b>" });
    expect(reads).toEqual(["rich"]);
  } finally {
    rich();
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

test("portable text policy is shared by explicit copies and every editor transfer", () => {
  const copies: string[] = [];
  const stop = installPortableLinkClipboard({
    isInternal: (text) => text.startsWith("help:"),
    toExternal: (text) => `https://desktop.test/#link=${encodeURIComponent(text)}`,
    fromExternal: (text) =>
      text.startsWith("https://desktop.test/#link=")
        ? decodeURIComponent(text.split("#link=")[1])
        : null,
    onCopied: (text) => copies.push(text),
  });
  try {
    const out = prepareCopiedText("help://wren");
    expect(out).toBe("https://desktop.test/#link=help%3A%2F%2Fwren");
    expect(preparePastedText(out)).toBe("help://wren");
    expect(prepareCopiedText("  ordinary text  ")).toBe("  ordinary text  ");
    expect(preparePastedText("  ordinary text  ")).toBe("  ordinary text  ");
    expect(copies).toEqual(["help://wren", "  ordinary text  "]);
    expect(prepareCopiedRichText("help://wren", "<b>help://wren</b>")).toEqual({
      text: out,
      html: out,
    });
    expect(prepareCopiedRichText("ordinary", "<b>ordinary</b>")).toEqual({
      text: "ordinary",
      html: "<b>ordinary</b>",
    });
  } finally {
    stop();
  }
});
test("clipboard is unavailable until explicitly bound, including images", async () => {
  {
    expect(readClipboardText()).rejects.toThrow("not bound");
    await Promise.resolve();
  }
  {
    expect(writeClipboardText("x")).rejects.toThrow("not bound");
    await Promise.resolve();
  }
  {
    expect(readClipboardImage()).rejects.toThrow("not bound");
    await Promise.resolve();
  }
  {
    expect(writeClipboardImage(new Uint8Array([1]))).rejects.toThrow("not bound");
    await Promise.resolve();
  }
});
