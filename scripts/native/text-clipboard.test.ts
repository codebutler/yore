import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { dlopen } from "bun:ffi";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createNativeRenderer } from "./desktop.ts";
import { Window, CodeEditor } from "../../sdk/gui/toolkit.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";

// Explicit opt-in: this test temporarily writes the real macOS clipboard.
const nativeTest =
  process.platform === "darwin" &&
  process.env.YORE_SKIA_FFI_LIBRARY &&
  process.env.YORE_SKIA_GPU_TESTS === "1" &&
  process.env.YORE_NATIVE_CLIPBOARD_TESTS === "1"
    ? test
    : test.skip;

nativeTest(
  "native editor shortcuts use the OS clipboard without changing source bytes on copy",
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "yore-text-clipboard-"));
    try {
      const library = join(scratch, "probe.dylib");
      const compile = Bun.spawnSync([
        "xcrun",
        "clang++",
        "-fobjc-arc",
        "-dynamiclib",
        "-framework",
        "AppKit",
        fileURLToPath(new URL("./text-clipboard-probe.mm", import.meta.url)),
        "-o",
        library,
      ]);
      if (compile.exitCode) throw new Error(new TextDecoder().decode(compile.stderr));
      const probe = dlopen(library, {
        clipboard_save: { args: [], returns: "i32" },
        clipboard_count: { args: [], returns: "i32" },
        clipboard_owned: { args: [], returns: "void" },
        clipboard_restore: { args: [], returns: "i32" },
      });
      try {
        const host = await createNativeRenderer({
          library: required(
            process.env.YORE_SKIA_FFI_LIBRARY,
            "scripts/native/text-clipboard.test.ts:46",
          ),
          repository: fileURLToPath(new URL("../../", import.meta.url)),
          preferences: {
            read: () => ({
              palette: themePalette("light"),
              colorScheme: "light",
              reducedMotion: true,
            }),
            subscribe: () => () => {},
          },
          links: { open: () => {} },
        });
        let saved = false;
        try {
          expect(probe.symbols.clipboard_save()).toBe(1);
          saved = true;
          const source = "Clipboard café e\u0301 👩🏽‍💻 אבג\r\n\tsecond line\r\n";
          const editor = new CodeEditor().doc(source).grow();
          const win = new Window({
            frame: { name: "OS clipboard verification", width: 480, height: 240 },
          })
            .flexCol()
            .child(editor);
          host.host.environment.mount(win);
          win.reveal(false);
          win.applyFrameState({ active: true });
          editor.focus();
          host.scheduler.advance(16);
          const surface = host.host.renderer.tree(win.frameId()).editor(editor.id);
          await surface.layoutsSettled();
          const key = (value: string) =>
            host.keyboard.dispatch({
              kind: "down",
              key: value,
              code: value,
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
          probe.symbols.clipboard_owned();
          expect(host.window.readClipboardText() === source).toBe(true);
          expect(editor.getValue()).toBe(source);
          key("x");
          probe.symbols.clipboard_owned();
          expect(editor.getValue()).toBe("");
          expect(host.window.readClipboardText() === source).toBe(true);
          key("v");
          expect(editor.getValue()).toBe(source);
          editor.undo();
          expect(editor.getValue()).toBe("");
          editor.undo();
          expect(editor.getValue()).toBe(source);
          editor.readOnly(true);
          host.scheduler.advance(16);
          const beforeReadOnly = probe.symbols.clipboard_count();
          key("a");
          key("x");
          key("v");
          const afterReadOnly = probe.symbols.clipboard_count();
          // These shortcuts execute synchronously; retain their writes for
          // restoration even if the no-write assertion detects a regression.
          probe.symbols.clipboard_owned();
          expect(afterReadOnly).toBe(beforeReadOnly);
          expect(editor.getValue()).toBe(source);
        } finally {
          try {
            if (saved) expect(probe.symbols.clipboard_restore()).toBe(1);
          } finally {
            await host.dispose();
          }
        }
        expect(host.native.resources).toBe(0);
      } finally {
        probe.close();
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
