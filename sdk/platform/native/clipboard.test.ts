import { expect, mock, test } from "bun:test";
import { nativeClipboardHost, type NativeClipboardWindow } from "./clipboard.ts";

const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x05]);

test("nativeClipboardHost bridges readData, writeData, and writeRich across PNG, HTML, and text", async () => {
  let text: string | null = "hello";
  let html: string | null = "<b>hello</b>";
  let png: Uint8Array | null = VALID_PNG;

  const win: NativeClipboardWindow = {
    readClipboardText: () => text,
    writeClipboardText: mock((v: string) => {
      text = v;
      return true;
    }),
    readClipboardHtml: () => html,
    writeClipboardRich: mock((t: string, h: string) => {
      text = t;
      html = h;
      return true;
    }),
    readClipboardImage: () => png,
    writeClipboardImage: mock((p: Uint8Array) => {
      png = p;
      return true;
    }),
  };

  let active: NativeClipboardWindow | null = win;
  const host = nativeClipboardHost(() => active);

  // readData returns text, html, and PNG together in one request.
  expect(await host.readData?.()).toEqual({
    text: "hello",
    html: "<b>hello</b>",
    mimes: { "image/png": VALID_PNG },
  });

  // Image-only native pasteboard still reads cleanly when text/html are null.
  text = null;
  html = null;
  expect(await host.readData?.()).toEqual({ mimes: { "image/png": VALID_PNG } });

  // writeData prioritizes PNG, then rich HTML, then plain text.
  expect(await host.writeData?.({ mimes: { "image/png": VALID_PNG }, text: "cap" })).toBe(true);
  expect(win.writeClipboardImage).toHaveBeenCalledWith(VALID_PNG);

  expect(await host.writeData?.({ text: "rich", html: "<i>rich</i>" })).toBe(true);
  expect(win.writeClipboardRich).toHaveBeenCalledWith("rich", "<i>rich</i>");

  expect(await host.writeData?.({ text: "plain" })).toBe(true);
  expect(win.writeClipboardText).toHaveBeenCalledWith("plain");

  expect(await host.writeRich?.("t", "<u>t</u>")).toBe(true);
  expect(win.writeClipboardRich).toHaveBeenLastCalledWith("t", "<u>t</u>");

  // A window that cannot say it is a password copies none.
  expect(await host.writeSecret?.("hunter2")).toBe(false);
  expect(await host.holdsSecret?.()).toBe(false);
  win.writeClipboardSecret = mock(() => true);
  win.clipboardHoldsSecret = () => true;
  expect(await host.writeSecret?.("hunter2")).toBe(true);
  expect(win.writeClipboardSecret).toHaveBeenCalledWith("hunter2");
  expect(await host.holdsSecret?.()).toBe(true);

  // With no open native window, reads return null and writes return false.
  active = null;
  expect(await host.readData?.()).toBeNull();
  expect(await host.writeData?.({ text: "x" })).toBe(false);
  expect(await host.writeRich?.("x", "<b>x</b>")).toBe(false);
});
