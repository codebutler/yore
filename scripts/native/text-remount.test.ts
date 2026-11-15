import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { createNativeRenderer } from "./desktop.ts";
import { Window, CodeEditor } from "../../sdk/gui/toolkit.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";

const gpuTest =
  process.env.YORE_SKIA_FFI_LIBRARY && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

// Programmatic widget transfer through the actual native renderer, not HID input.
gpuTest(
  "native editor transfer retains observed document bytes and moved breakpoints",
  async () => {
    const host = await createNativeRenderer({
      library: required(
        process.env.YORE_SKIA_FFI_LIBRARY,
        "scripts/native/text-remount.test.ts:15",
      ),
      repository: fileURLToPath(new URL("../../", import.meta.url)),
      preferences: {
        read: () => ({ palette: themePalette("light"), colorScheme: "light", reducedMotion: true }),
        subscribe: () => () => {},
      },
      links: { open: () => {} },
    });
    try {
      const editor = new CodeEditor().doc("first\r\nsecond").breakpoints([2]).grow();
      const first = new Window({
        frame: { name: "First editor owner", width: 480, height: 300 },
      }).child(editor);
      const second = new Window({
        frame: { name: "Second editor owner", width: 480, height: 300 },
      });
      const before = host.host.environment.mount(first);
      const after = host.host.environment.mount(second);
      first.reveal(false);
      second.reveal(false);
      before.flush();
      after.flush();
      editor.applyEdits([{ line: 1, col: 1, endLine: 1, endCol: 1, text: "prefix\r\n" }]);
      expect(editor.snapshot().state.content.codeEditor?.document).toBe(
        "prefix\r\nfirst\r\nsecond",
      );
      expect(editor.snapshot().state.content.codeEditor?.breakpoints).toEqual([3]);
      second.child(editor);
      before.flush();
      after.flush();
      host.scheduler.advance(16);
      expect(editor.getValue()).toBe("prefix\r\nfirst\r\nsecond");
      const transferred = host.host.renderer
        .tree(second.frameId())
        .editor(editor.id)
        .apply({ type: "read" });
      expect(transferred.document).toBe("prefix\r\nfirst\r\nsecond");
      expect(transferred.lineMarkers.filter((marker) => marker.kind === "breakpoint")).toEqual([
        { kind: "breakpoint", from: 15, to: 21 },
      ]);
      expect(editor.snapshot().state.content.codeEditor?.breakpoints).toEqual([3]);
      before.dispose();
      expect(editor.getValue()).toBe("prefix\r\nfirst\r\nsecond");
      after.dispose();
    } finally {
      await host.dispose();
      await host.host.environment.retirement.settled();
    }
    expect(host.native.resources).toBe(0);
  },
);
