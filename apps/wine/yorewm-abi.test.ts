import { describe, expect, test } from "bun:test";
import {
  decodeChrome,
  decodeClipboard,
  decodeInput,
  decodeYoreMessage,
  encodeChrome,
  encodeClipboard,
  encodeGuestMessage,
  encodeInput,
  YORE_FMT,
} from "./yorewm-abi.ts";

describe("yorewm-abi", () => {
  test("CREATE / DESTROY / POS / TITLE round-trip", () => {
    const create = decodeYoreMessage(
      encodeGuestMessage({
        type: "CREATE",
        hwnd: 0x100,
        parent: 0,
        style: 0x10cf0000,
        exstyle: 0,
        x: 10,
        y: 20,
        w: 320,
        h: 240,
        title: "Hello",
      }),
    );
    expect(create).toEqual({
      type: "CREATE",
      hwnd: 0x100,
      parent: 0,
      style: 0x10cf0000,
      exstyle: 0,
      x: 10,
      y: 20,
      w: 320,
      h: 240,
      title: "Hello",
    });

    expect(decodeYoreMessage(encodeGuestMessage({ type: "DESTROY", hwnd: 7 }))).toEqual({
      type: "DESTROY",
      hwnd: 7,
    });

    expect(
      decodeYoreMessage(
        encodeGuestMessage({ type: "POS", hwnd: 1, x: 2, y: 3, w: 4, h: 5, flags: 6, owner: 7 }),
      ),
    ).toEqual({ type: "POS", hwnd: 1, x: 2, y: 3, w: 4, h: 5, flags: 6, owner: 7 });

    expect(
      decodeYoreMessage(encodeGuestMessage({ type: "TITLE", hwnd: 9, title: "Calc" })),
    ).toEqual({ type: "TITLE", hwnd: 9, title: "Calc" });
  });

  test("SURFACE_FLUSH carries BGRA pixels", () => {
    const pixels = new Uint8Array([0, 0, 255, 255, 0, 255, 0, 255]); // red, green
    const msg = decodeYoreMessage(
      encodeGuestMessage({
        type: "SURFACE_FLUSH",
        hwnd: 1,
        x: 0,
        y: 0,
        w: 2,
        h: 1,
        format: YORE_FMT.BGRA32,
        pitch: 8,
        pixels,
      }),
    );
    expect(msg?.type).toBe("SURFACE_FLUSH");
    if (msg?.type !== "SURFACE_FLUSH") return;
    expect(msg.w).toBe(2);
    expect(msg.pitch).toBe(8);
    expect([...msg.pixels]).toEqual([0, 0, 255, 255, 0, 255, 0, 255]);
  });

  test("encodeInput / encodeChrome round-trip", () => {
    const input = decodeInput(
      encodeInput({
        hwnd: 42,
        kind: "down",
        x: 10,
        y: 20,
        button: 0,
        abs: true,
        dbl: true,
      }),
    );
    expect(input).toMatchObject({
      hwnd: 42,
      kind: "down",
      x: 10,
      y: 20,
      button: 0,
      abs: true,
      dbl: true,
    });

    const chrome = decodeChrome(encodeChrome({ hwnd: 42, action: "close" }));
    expect(chrome).toEqual({ hwnd: 42, action: "close", x: 0, y: 0, w: 0, h: 0 });

    const moved = decodeChrome(encodeChrome({ hwnd: 7, action: "move", x: 40, y: 60 }));
    expect(moved).toEqual({ hwnd: 7, action: "move", x: 40, y: 60, w: 0, h: 0 });
  });

  test("ICON / CLIPBOARD_SET / FULLSCREEN / H2G CLIPBOARD", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const icon = decodeYoreMessage(encodeGuestMessage({ type: "ICON", hwnd: 3, png }));
    expect(icon?.type).toBe("ICON");
    if (icon?.type === "ICON") {
      expect(icon.hwnd).toBe(3);
      expect([...icon.png]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    }

    expect(decodeYoreMessage(encodeGuestMessage({ type: "CLIPBOARD_SET", text: "hi" }))).toEqual({
      type: "CLIPBOARD_SET",
      text: "hi",
    });

    expect(
      decodeYoreMessage(encodeGuestMessage({ type: "FULLSCREEN", hwnd: 9, enter: true })),
    ).toEqual({ type: "FULLSCREEN", hwnd: 9, enter: true });

    expect(decodeClipboard(encodeClipboard("paste me"))).toBe("paste me");
  });
});

describe("yorewm-abi POS owner", () => {
  test("a pre-owner (6-field) POS frame still decodes", () => {
    // The guest FS ships on the disc channel, the host on gh-pages — a host
    // update can land before a client's channel catches up, so the shorter
    // frame an older wineyore.drv writes must not fail to decode.
    const full = encodeGuestMessage({
      type: "POS",
      hwnd: 1,
      x: 2,
      y: 3,
      w: 4,
      h: 5,
      flags: 6,
      owner: 7,
    });
    const legacy = new Uint8Array(full.length - 4);
    legacy.set(full.subarray(0, full.length - 4));
    new DataView(legacy.buffer).setUint32(8, 6 * 4, true); // payload = 6 fields
    expect(decodeYoreMessage(legacy)).toEqual({
      type: "POS",
      hwnd: 1,
      x: 2,
      y: 3,
      w: 4,
      h: 5,
      flags: 6,
      owner: 0,
    });
  });
});
