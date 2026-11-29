import { required } from "../../sdk/std/testing/required.ts";
import { toExternalLink } from "../../sdk/system/urls.ts";
import { bindPortableLinkBase } from "../../sdk/platform/portable-link-base.ts";
import { expect, spyOn, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { createNativeRenderer } from "./desktop.ts";
import { CodeEditor, Window } from "../../sdk/gui/toolkit.ts";
import { themePreferences } from "../../sdk/platform/theme-palette.ts";
import { installPortableLinkClipboard } from "../../sdk/platform/clipboard.ts";
import { bindFontsReady, fontsReady } from "../../sdk/platform/fonts.ts";

const nativeTest =
  process.env.YORE_SKIA_FFI_LIBRARY && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

nativeTest(
  "native editor copy/cut/paste shares portable policy and the native font service",
  async () => {
    const host = await createNativeRenderer({
      library: required(process.env.YORE_SKIA_FFI_LIBRARY, "scripts/native/host-seams.test.ts:18"),
      repository: fileURLToPath(new URL("../../", import.meta.url)),
      preferences: { read: () => themePreferences(false, true, "blue"), subscribe: () => () => {} },
      links: { open: () => {} },
    });
    // The OS byte boundary is controlled here: this test never overwrites a user's clipboard.
    let clipboard = "";
    const read = spyOn(host.window, "readClipboardText").mockImplementation(() => clipboard);
    const write = spyOn(host.window, "writeClipboardText").mockImplementation((text) => {
      clipboard = text;
      return true;
    });
    const releaseBase = bindPortableLinkBase("https://desktop.test/");
    const copies: string[] = [];
    const releasePolicy = installPortableLinkClipboard({
      isInternal: (text) => text.startsWith("help:"),
      toExternal: toExternalLink,
      fromExternal: (text) =>
        text.startsWith("https://desktop.test/#link=")
          ? decodeURIComponent(
              required(text.split("#link=")[1], "scripts/native/host-seams.test.ts:37"),
            )
          : null,
      onCopied: (text) => copies.push(text),
    });
    const releaseFonts = bindFontsReady(() =>
      host.host.environment.services.fonts.ready(["ui", "mono"]),
    );
    try {
      await fontsReady();
      const editor = new CodeEditor().doc("help://wren").grow();
      const win = new Window({ frame: { name: "Host clipboard policy", width: 480, height: 240 } })
        .flexCol()
        .child(editor);
      host.host.environment.mount(win);
      win.reveal(false);
      win.applyFrameState({ active: true });
      editor.focus();
      host.scheduler.advance(16);
      await host.host.renderer.tree(win.frameId()).editor(editor.id).layoutsSettled();
      const key = (key: string) =>
        host.keyboard.dispatch({
          kind: "down",
          key,
          code: key,
          keyCode: 0,
          location: 0,
          repeat: false,
          shift: false,
          meta: true,
          ctrl: false,
          alt: false,
          composing: false,
          inText: true,
          preventDefault() {},
          consume() {},
        });
      key("a");
      key("c");
      expect(clipboard).toBe("https://desktop.test/#link=help%3A%2F%2Fwren");
      expect(editor.getValue()).toBe("help://wren");
      key("x");
      expect(editor.getValue()).toBe("");
      key("v");
      expect(editor.getValue()).toBe("help://wren");
      expect(copies).toEqual(["help://wren", "help://wren"]);
      editor.undo();
      expect(editor.getValue()).toBe("");
      expect(typeof host.window.readClipboardImage).toBe("function");
      expect(typeof host.window.writeClipboardImage).toBe("function");
    } finally {
      releaseFonts();
      releasePolicy();
      releaseBase();
      read.mockRestore();
      write.mockRestore();
      await host.dispose();
    }
    expect(host.native.resources).toBe(0);
  },
);
