import { expect, test } from "bun:test";
import { dlopen } from "bun:ffi";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createNativeRenderer } from "./desktop.ts";
import { Window, Input } from "../../sdk/gui/toolkit.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";

const nativeTest =
  process.platform === "darwin" &&
  process.env.YORE_SKIA_FFI_LIBRARY &&
  process.env.YORE_SKIA_GPU_TESTS === "1"
    ? test
    : test.skip;

nativeTest("AppKit setters traverse the native queue and shared editing owner", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "yore-text-accessibility-"));
  try {
    const library = join(scratch, "probe.dylib");
    const compile = Bun.spawnSync([
      "xcrun",
      "clang++",
      "-fobjc-arc",
      "-dynamiclib",
      "-framework",
      "AppKit",
      fileURLToPath(new URL("./text-accessibility-probe.mm", import.meta.url)),
      "-o",
      library,
    ]);
    if (compile.exitCode !== 0) throw new Error(new TextDecoder().decode(compile.stderr));
    const probe = dlopen(library, {
      ax_ranges: { args: ["i32", "buffer", "buffer_length"], returns: "i32" },
      ax_select_multiple: { args: ["i32"], returns: "i32" },
      ax_select: { args: ["i32", "u64", "u64"], returns: "i32" },
      ax_replace: { args: ["i32", "buffer", "buffer_length"], returns: "i32" },
    });
    try {
      const host = await createNativeRenderer({
        library: process.env.YORE_SKIA_FFI_LIBRARY!,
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
      try {
        const input = new Input().value("one two");
        const win = new Window({
          frame: { name: "Text accessibility", width: 400, height: 200 },
        }).children([input]);
        const mount = host.host.environment.mount(win);
        win.reveal(false);
        win.applyFrameState({ active: true });
        input.selectAll();
        host.scheduler.advance(16);
        host.accessibility.update(true);
        const id = host.window.windowInfo().id;
        // In-process AppKit selector calls exercise the real peer/queue/FFI.
        // This is synthetic acceptance, not VoiceOver or physical input.
        expect(probe.symbols.ax_select(id, 4, 3)).toBe(1);
        const selected = host.window.events().find((event) => event.values[0] === 17)!;
        expect(selected).toBeDefined();
        expect(host.accessibility.event(selected.values, selected.text)).toBe(true);
        expect(input.textSelection()).toEqual({ start: 4, end: 7, direction: "forward" });
        host.accessibility.update(true);
        // Exceeds the first event-transfer buffer and includes an embedded NUL.
        const replacement = "three\0" + "tail".repeat(100);
        const bytes = new TextEncoder().encode(replacement);
        expect(probe.symbols.ax_replace(id, bytes, bytes)).toBe(1);
        const event = host.window.events().find((value) => value.values[0] === 18)!;
        expect(event).toBeDefined();
        expect(event.text).toBe(replacement);
        expect(host.accessibility.event(event.values, event.text)).toBe(true);
        expect(input.getValue()).toBe("one " + replacement);
        expect(host.accessibility.event(event.values, event.text)).toBe(false);
        host.host.renderer.textInput({ type: "command", action: { type: "undo" } });
        expect(input.getValue()).toBe("one two");
        host.accessibility.update(true);
        expect(probe.symbols.ax_select_multiple(id)).toBe(1);
        const multiple = host.window.events().find((value) => value.values[0] === 19)!;
        expect(multiple).toBeDefined();
        expect(host.accessibility.event(multiple.values, multiple.text)).toBe(true);
        host.accessibility.update(true);
        const ranges = new Float64Array(4);
        expect(probe.symbols.ax_ranges(id, ranges, ranges)).toBe(2);
        expect([...ranges]).toEqual([4, 3, 0, 3]);
        const insert = new TextEncoder().encode("X");
        expect(probe.symbols.ax_replace(id, insert, insert)).toBe(1);
        const multiEdit = host.window.events().find((value) => value.values[0] === 18)!;
        expect(host.accessibility.event(multiEdit.values, multiEdit.text)).toBe(true);
        expect(input.getValue()).toBe("X X");
        host.host.renderer.textInput({ type: "command", action: { type: "undo" } });
        expect(input.getValue()).toBe("one two");
        host.accessibility.update(true);
        expect(probe.symbols.ax_ranges(id, ranges, ranges)).toBe(2);
        expect([...ranges]).toEqual([4, 3, 0, 3]);
        mount.dispose();
        host.accessibility.update(true);
        expect(probe.symbols.ax_select(id, 0, 0)).toBe(0);
      } finally {
        host.dispose();
        await host.host.environment.retirement.settled();
      }
      expect(host.native.resources).toBe(0);
    } finally {
      probe.close();
    }
  } finally {
    await rm(scratch, { recursive: true });
  }
});
