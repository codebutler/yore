import { afterEach, describe, expect, test } from "bun:test";
import { browserClipboard } from "./browser-clipboard.ts";

const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

const scope = globalThis as unknown as Record<string, unknown>;
const savedNavigator = Object.getOwnPropertyDescriptor(scope, "navigator");
const savedClipboardItem = Object.getOwnPropertyDescriptor(scope, "ClipboardItem");
const savedCreateImageBitmap = Object.getOwnPropertyDescriptor(scope, "createImageBitmap");
const savedOffscreenCanvas = Object.getOwnPropertyDescriptor(scope, "OffscreenCanvas");

function restoreGlobals(): void {
  if (savedNavigator) Object.defineProperty(scope, "navigator", savedNavigator);
  else delete scope.navigator;
  if (savedClipboardItem) Object.defineProperty(scope, "ClipboardItem", savedClipboardItem);
  else delete scope.ClipboardItem;
  if (savedCreateImageBitmap)
    Object.defineProperty(scope, "createImageBitmap", savedCreateImageBitmap);
  else delete scope.createImageBitmap;
  if (savedOffscreenCanvas) Object.defineProperty(scope, "OffscreenCanvas", savedOffscreenCanvas);
  else delete scope.OffscreenCanvas;
}

afterEach(restoreGlobals);

class FakeClipboardItem {
  static supports?: (type: string) => boolean;
  readonly types: string[];
  constructor(readonly data: Record<string, Blob>) {
    this.types = Object.keys(data);
  }
  getType(type: string): Promise<Blob> {
    const blob = this.data[type];
    if (!blob) return Promise.reject(new Error(`Missing type ${type}`));
    return Promise.resolve(blob);
  }
}

describe("browserClipboard multi-MIME readData / writeData / writeRich", () => {
  test("readData collects text, HTML, and image MIMEs in ONE navigator.clipboard.read() call", async () => {
    let readCalls = 0;
    Object.defineProperty(scope, "navigator", {
      configurable: true,
      value: {
        clipboard: {
          readText: () => Promise.resolve("should not be called"),
          read: () => {
            readCalls++;
            return Promise.resolve([
              new FakeClipboardItem({
                "text/plain": new Blob(["hello"], { type: "text/plain" }),
                "text/html": new Blob(["<b>hello</b>"], { type: "text/html" }),
                "image/png": new Blob([VALID_PNG], { type: "image/png" }),
                "image/jpeg": new Blob([VALID_JPEG], { type: "image/jpeg" }),
              }),
            ]);
          },
        },
      },
    });
    const data = await browserClipboard.readData?.();
    expect(readCalls).toBe(1);
    expect(data).toEqual({
      text: "hello",
      html: "<b>hello</b>",
      mimes: {
        "image/png": VALID_PNG,
        "image/jpeg": VALID_JPEG,
      },
    });
  });

  test("readData falls back to readText when clipboard.read() is refused", async () => {
    Object.defineProperty(scope, "navigator", {
      configurable: true,
      value: {
        clipboard: {
          read: () => Promise.reject(new Error("read denied")),
          readText: () => Promise.resolve("fallback text"),
        },
      },
    });
    expect(await browserClipboard.readData?.()).toEqual({ text: "fallback text" });
  });

  test("writeData writes combined ClipboardItem and falls back cleanly when extra MIME write is rejected", async () => {
    const writtenItems: Array<Record<string, Blob>> = [];
    const writeTextCalls: string[] = [];
    let rejectWithExtra = true;
    FakeClipboardItem.supports = (type) => type === "image/jpeg";
    Object.defineProperty(scope, "ClipboardItem", {
      configurable: true,
      value: FakeClipboardItem,
    });
    Object.defineProperty(scope, "navigator", {
      configurable: true,
      value: {
        clipboard: {
          write: (items: FakeClipboardItem[]) => {
            const first = items[0];
            if (!first) return Promise.reject(new Error("empty"));
            writtenItems.push(first.data);
            if (rejectWithExtra && "image/jpeg" in first.data) {
              return Promise.reject(new Error("jpeg combo rejected"));
            }
            return Promise.resolve();
          },
          writeText: (text: string) => {
            writeTextCalls.push(text);
            return Promise.resolve();
          },
        },
      },
    });

    const ok = await browserClipboard.writeData?.({
      text: "caption",
      html: "<em>caption</em>",
      mimes: { "image/png": VALID_PNG, "image/jpeg": VALID_JPEG },
    });
    expect(ok).toBe(true);
    // First attempt included image/jpeg via ClipboardItem.supports; fallback retried core subset.
    expect(writtenItems).toHaveLength(2);
    expect(Object.keys(writtenItems[0] ?? {}).sort()).toEqual([
      "image/jpeg",
      "image/png",
      "text/html",
      "text/plain",
    ]);
    expect(Object.keys(writtenItems[1] ?? {}).sort()).toEqual([
      "image/png",
      "text/html",
      "text/plain",
    ]);

    // writeRich writes both text/plain and text/html.
    rejectWithExtra = false;
    writtenItems.length = 0;
    expect(await browserClipboard.writeRich?.("plain", "<b>plain</b>")).toBe(true);
    expect(Object.keys(writtenItems[0] ?? {}).sort()).toEqual(["text/html", "text/plain"]);
    expect(writeTextCalls).toEqual([]);
  });

  test("writeData transcodes JPEG-only clipboard payloads to image/png when browser canvas decoding is available", async () => {
    let closedBitmap = false;
    const writtenItems: Array<Record<string, Blob>> = [];
    FakeClipboardItem.supports = () => false;
    Object.defineProperty(scope, "ClipboardItem", {
      configurable: true,
      value: FakeClipboardItem,
    });
    Object.defineProperty(scope, "createImageBitmap", {
      configurable: true,
      value: () =>
        Promise.resolve({
          width: 2,
          height: 2,
          close: () => {
            closedBitmap = true;
          },
        }),
    });
    Object.defineProperty(scope, "OffscreenCanvas", {
      configurable: true,
      value: class {
        constructor(
          readonly width: number,
          readonly height: number,
        ) {}
        getContext() {
          return { drawImage() {} };
        }
        convertToBlob() {
          return Promise.resolve(new Blob([VALID_PNG], { type: "image/png" }));
        }
      },
    });
    Object.defineProperty(scope, "navigator", {
      configurable: true,
      value: {
        clipboard: {
          write: (items: FakeClipboardItem[]) => {
            const first = items[0];
            if (first) writtenItems.push(first.data);
            return Promise.resolve();
          },
          writeText: () => Promise.resolve(),
        },
      },
    });

    expect(await browserClipboard.writeData?.({ mimes: { "image/jpeg": VALID_JPEG } })).toBe(true);
    expect(closedBitmap).toBe(true);
    expect(Object.keys(writtenItems[0] ?? {})).toEqual(["image/png"]);
    const pngBlob = writtenItems[0]?.["image/png"];
    expect(
      new Uint8Array(await (pngBlob?.arrayBuffer() ?? Promise.resolve(new ArrayBuffer(0)))),
    ).toEqual(VALID_PNG);
  });
});
