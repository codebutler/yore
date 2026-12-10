import { describe, expect, test } from "bun:test";
import {
  buildWaylandSelectionMap,
  clipboardDataEquals,
  clipboardDataTransferables,
  decodeTextPayload,
  HTML_OFFER_MIMES,
  isSupportedClipboardMime,
  negotiateGuestSelectionPlan,
  normalizeClipboardMime,
  preferredRasterImage,
  readNegotiatedSelection,
  sanitizeClipboardData,
  TEXT_OFFER_MIMES,
  validateBinaryPayload,
  type WaylandClipboardData,
} from "./clipboard.ts";

const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const VALID_PNG_2 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const VALID_GIF = new TextEncoder().encode("GIF89a\x01\x00\x01\x00");
const VALID_WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38,
]);
const VALID_BMP = new Uint8Array([
  0x42, 0x4d, 0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0e, 0x00, 0x00, 0x00,
]);
const VALID_SVG = new TextEncoder().encode('<?xml version="1.0"?><svg viewBox="0 0 1 1"></svg>');
const VALID_URI_LIST = new TextEncoder().encode("# comment\r\nhttps://example.com/a.png\r\n");

describe("normalizeClipboardMime", () => {
  test("normalizes standard Wayland, X11, image, and rich MIME strings", () => {
    expect(normalizeClipboardMime("text/plain;charset=utf-8")).toEqual({
      canonical: "text/plain",
      charset: "utf-8",
    });
    expect(normalizeClipboardMime(' TEXT/PLAIN ; charset="UTF-8" ')).toEqual({
      canonical: "text/plain",
      charset: "utf-8",
    });
    expect(normalizeClipboardMime("UTF8_STRING")).toEqual({
      canonical: "text/plain",
      charset: "utf-8",
    });
    expect(normalizeClipboardMime("TEXT")).toEqual({ canonical: "text/plain" });
    expect(normalizeClipboardMime("STRING")).toEqual({ canonical: "text/plain" });
    expect(normalizeClipboardMime("text/html; charset=utf-16le")).toEqual({
      canonical: "text/html",
      charset: "utf-16le",
    });
    expect(normalizeClipboardMime("IMAGE/PNG")).toEqual({ canonical: "image/png" });
    expect(normalizeClipboardMime("image/jpg")).toEqual({ canonical: "image/jpeg" });
    expect(normalizeClipboardMime("image/x-MS-bmp")).toEqual({ canonical: "image/bmp" });
    expect(normalizeClipboardMime("image/webp")).toEqual({ canonical: "image/webp" });
    expect(normalizeClipboardMime("image/gif")).toEqual({ canonical: "image/gif" });
    expect(normalizeClipboardMime("image/svg+xml")).toEqual({ canonical: "image/svg+xml" });
    expect(normalizeClipboardMime("text/uri-list")).toEqual({ canonical: "text/uri-list" });
  });

  test("rejects malformed, unsupported, NUL-containing, and unknown-charset MIME strings", () => {
    for (const bad of [
      "",
      "   ",
      "text/plain\0",
      "image/png\n",
      "image /png",
      "application/octet-stream",
      "application/x-gimp-image",
      "TARGETS",
      "TIMESTAMP",
      "text/plain;charset=ebcdic",
      "text/html;charset=bogus",
      "a".repeat(257),
    ]) {
      expect(normalizeClipboardMime(bad)).toBeNull();
      expect(isSupportedClipboardMime(bad)).toBe(false);
    }
  });
});

describe("decodeTextPayload", () => {
  test("decodes UTF-8, strips trailing NULs and BOM, and supports UTF-16LE/BE", () => {
    const enc = new TextEncoder();
    expect(decodeTextPayload(enc.encode("hello"))).toBe("hello");
    expect(decodeTextPayload(new Uint8Array([...enc.encode("hello"), 0, 0]))).toBe("hello");
    expect(decodeTextPayload(new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode("bom")]))).toBe("bom");
    expect(decodeTextPayload(new Uint8Array(0))).toBe("");

    // UTF-16LE with BOM: "Hi" + trailing UTF-16 NUL
    const utf16le = new Uint8Array([0xff, 0xfe, 0x48, 0x00, 0x69, 0x00, 0x00, 0x00]);
    expect(decodeTextPayload(utf16le, "utf-16")).toBe("Hi");
    // UTF-16BE with BOM: "Hi"
    const utf16be = new Uint8Array([0xfe, 0xff, 0x00, 0x48, 0x00, 0x69]);
    expect(decodeTextPayload(utf16be)).toBe("Hi");
  });

  test("rejects invalid UTF-8, embedded NUL, odd UTF-16 bytes, and oversized payloads", () => {
    expect(decodeTextPayload(new Uint8Array([0xff, 0xfe, 0x80]), "utf-8")).toBeNull();
    expect(decodeTextPayload(new Uint8Array([0x61, 0x00, 0x62]))).toBeNull();
    expect(decodeTextPayload(new Uint8Array([0x48, 0x00, 0x69]), "utf-16le")).toBeNull();
    expect(decodeTextPayload(new TextEncoder().encode("abcdef"), "utf-8", 4)).toBeNull();
  });
});

describe("validateBinaryPayload", () => {
  test("accepts valid headers for all supported binary and rich MIME types", () => {
    expect(validateBinaryPayload("image/png", VALID_PNG)).toBe(true);
    expect(validateBinaryPayload("image/jpeg", VALID_JPEG)).toBe(true);
    expect(validateBinaryPayload("image/gif", VALID_GIF)).toBe(true);
    expect(validateBinaryPayload("image/webp", VALID_WEBP)).toBe(true);
    expect(validateBinaryPayload("image/bmp", VALID_BMP)).toBe(true);
    expect(validateBinaryPayload("image/svg+xml", VALID_SVG)).toBe(true);
    expect(validateBinaryPayload("text/uri-list", VALID_URI_LIST)).toBe(true);
  });

  test("rejects mismatched magic bytes, empty buffers, oversized payloads, and invalid text binaries", () => {
    expect(validateBinaryPayload("image/png", new Uint8Array(0))).toBe(false);
    expect(validateBinaryPayload("image/png", VALID_JPEG)).toBe(false);
    expect(validateBinaryPayload("image/jpeg", VALID_PNG)).toBe(false);
    expect(validateBinaryPayload("image/webp", new TextEncoder().encode("RIFF1234AVI "))).toBe(
      false,
    );
    expect(validateBinaryPayload("image/bmp", new Uint8Array([0x42, 0x4d, 0x00]))).toBe(false);
    expect(validateBinaryPayload("image/svg+xml", new TextEncoder().encode("<html></html>"))).toBe(
      false,
    );
    expect(
      validateBinaryPayload("text/uri-list", new TextEncoder().encode("# only comment\n")),
    ).toBe(false);
    expect(validateBinaryPayload("image/png", VALID_PNG, 4)).toBe(false);
  });
});

describe("sanitizeClipboardData", () => {
  test("preserves valid multi-MIME snapshots and normalizes aliases", () => {
    const clean = sanitizeClipboardData({
      text: "Caption\0",
      html: "<b>Caption</b>",
      mimes: {
        "image/png": VALID_PNG,
        "image/jpg": VALID_JPEG,
        "text/uri-list": VALID_URI_LIST,
      },
    });
    expect(clean).toEqual({
      text: "Caption",
      html: "<b>Caption</b>",
      mimes: {
        "image/png": VALID_PNG,
        "image/jpeg": VALID_JPEG,
        "text/uri-list": VALID_URI_LIST,
      },
    });
  });

  test("drops invalid or oversized entries while preserving valid siblings and enforces total budget", () => {
    const clean = sanitizeClipboardData(
      {
        text: "ok",
        mimes: {
          "image/png": new Uint8Array([1, 2, 3]), // invalid PNG signature
          "image/jpeg": VALID_JPEG, // valid (6 bytes)
          "application/x-bad": new Uint8Array([9, 9]), // unsupported
        },
      },
      { maxTotalBytes: 20 },
    );
    expect(clean).toEqual({
      text: "ok",
      mimes: { "image/jpeg": VALID_JPEG },
    });

    // Oversized total budget drops later MIME once budget is exhausted.
    const capped = sanitizeClipboardData(
      {
        text: "123456", // 6 bytes
        mimes: { "image/png": VALID_PNG }, // 10 bytes -> total 16 > 12
      },
      { maxTotalBytes: 12 },
    );
    expect(capped).toEqual({ text: "123456" });

    // Entirely invalid/empty snapshot returns null.
    expect(
      sanitizeClipboardData({
        text: "",
        mimes: { "image/png": new Uint8Array([0, 1, 2]) },
      }),
    ).toBeNull();
  });
});

describe("negotiateGuestSelectionPlan and readNegotiatedSelection", () => {
  test("prefers PNG over JPEG and does not wastefully read JPEG when PNG succeeds", async () => {
    const readOrder: string[] = [];
    const data = await readNegotiatedSelection(
      ["image/jpeg", "image/png", "text/plain", "text/plain;charset=utf-8", "text/html"],
      (mime) => {
        readOrder.push(mime);
        if (mime === "image/png") return Promise.resolve(VALID_PNG);
        if (mime === "image/jpeg") return Promise.resolve(VALID_JPEG);
        if (mime === "text/html") return Promise.resolve(new TextEncoder().encode("<img src=x>"));
        if (mime === "text/plain;charset=utf-8")
          return Promise.resolve(new TextEncoder().encode("pic"));
        return Promise.resolve(null);
      },
    );
    expect(data).toEqual({
      text: "pic",
      html: "<img src=x>",
      mimes: { "image/png": VALID_PNG },
    });
    expect(readOrder).toEqual(["image/png", "text/html", "text/plain;charset=utf-8"]);
  });

  test("falls back across image and text formats when preferred transfer fails, is invalid, or oversized", async () => {
    const readOrder: string[] = [];
    const data = await readNegotiatedSelection(
      ["image/png", "image/webp", "image/jpeg", "text/plain;charset=utf-8", "UTF8_STRING"],
      (mime) => {
        readOrder.push(mime);
        if (mime === "image/png") return Promise.resolve(new Uint8Array([0, 0, 0, 0])); // corrupt PNG
        if (mime === "image/webp") return Promise.reject(new Error("pipe timeout"));
        if (mime === "image/jpeg") return Promise.resolve(VALID_JPEG);
        if (mime === "text/plain;charset=utf-8") return Promise.resolve(null);
        if (mime === "UTF8_STRING")
          return Promise.resolve(new TextEncoder().encode("fallback text"));
        return Promise.resolve(null);
      },
    );
    expect(data).toEqual({
      text: "fallback text",
      mimes: { "image/jpeg": VALID_JPEG },
    });
    expect(readOrder).toEqual([
      "image/png",
      "image/webp",
      "image/jpeg",
      "text/plain;charset=utf-8",
      "UTF8_STRING",
    ]);
  });

  test("returns null when guest offers only unsupported MIME types", async () => {
    const plan = negotiateGuestSelectionPlan(["TARGETS", "application/x-custom"]);
    expect(plan).toEqual({
      text: [],
      html: [],
      rasterImages: [],
      vectorImages: [],
      extras: [],
    });
    expect(
      await readNegotiatedSelection(["TARGETS", "application/x-custom"], () =>
        Promise.resolve(VALID_PNG),
      ),
    ).toBeNull();
  });

  test("reads SVG alongside raster image and enforces maxItemBytes", async () => {
    const seenCaps = new Map<string, number>();
    const data = await readNegotiatedSelection(
      ["image/png", "image/svg+xml"],
      (mime, maxBytes) => {
        seenCaps.set(mime, maxBytes);
        if (mime === "image/png") return Promise.resolve(VALID_PNG);
        if (mime === "image/svg+xml") return Promise.resolve(VALID_SVG);
        return Promise.resolve(null);
      },
      { maxItemBytes: 128, maxTotalBytes: 200 },
    );
    expect(data).toEqual({
      mimes: {
        "image/png": VALID_PNG,
        "image/svg+xml": VALID_SVG,
      },
    });
    expect(seenCaps.get("image/png")).toBe(128);
    expect(seenCaps.get("image/svg+xml")).toBe(128);
  });
});

describe("buildWaylandSelectionMap, equality, and transferables", () => {
  test("expands aliases sharing backing Uint8Array instances and preserves binary MIMEs", () => {
    const map = buildWaylandSelectionMap({
      text: "hello",
      html: "<b>hello</b>",
      mimes: { "image/png": VALID_PNG, "image/jpeg": VALID_JPEG },
    });
    for (const mime of TEXT_OFFER_MIMES) {
      expect(map[mime]).toBe(map["text/plain"]);
    }
    for (const mime of HTML_OFFER_MIMES) {
      expect(map[mime]).toBe(map["text/html"]);
    }
    expect(map["image/png"]).toBe(VALID_PNG);
    expect(map["image/jpeg"]).toBe(VALID_JPEG);
    expect(
      preferredRasterImage({ mimes: { "image/jpeg": VALID_JPEG, "image/png": VALID_PNG } }),
    ).toEqual({ mime: "image/png", bytes: VALID_PNG });
  });

  test("clipboardDataEquals distinguishes same-length different text and same-length different PNGs", () => {
    expect(clipboardDataEquals({ text: "hello" }, { text: "hello" })).toBe(true);
    expect(clipboardDataEquals({ text: "hello" }, { text: "world" })).toBe(false);
    expect(
      clipboardDataEquals(
        { mimes: { "image/png": VALID_PNG } },
        { mimes: { "image/png": VALID_PNG } },
      ),
    ).toBe(true);
    expect(
      clipboardDataEquals(
        { mimes: { "image/png": VALID_PNG } },
        { mimes: { "image/png": VALID_PNG_2 } },
      ),
    ).toBe(false);
  });

  test("clipboardDataTransferables isolates subarray views so transferring never detaches source memory", () => {
    const big = new Uint8Array(32);
    big.set(VALID_PNG, 4);
    const slice = big.subarray(4, 4 + VALID_PNG.length);
    const input: WaylandClipboardData = { text: "img", mimes: { "image/png": slice } };
    const { payload, transfer } = clipboardDataTransferables(input);
    expect(transfer).toHaveLength(1);
    const cloned = structuredClone(payload, { transfer });
    expect(cloned.text).toBe("img");
    expect(cloned.mimes?.["image/png"]).toEqual(VALID_PNG);
    // Original buffer remains intact and undetached.
    expect(big.byteLength).toBe(32);
    expect(slice).toEqual(VALID_PNG);
  });
});
