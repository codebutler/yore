import { expect, test } from "bun:test";
import { TEXT_INPUT, TEXT_EDITING, startPageJourney } from "./page-journey.ts";
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

gpu(
  "Terminal runs the shell on native Skia with SDL text, keys and IME",
  async () => {
    const j = await startPageJourney(library!, "terminal-gpu");
    try {
      await j.desktop.ready;
      await (await import("../../sdk/system/apps.ts")).openApp("terminal");
      const terminal = () => j.trees().flatMap((tree) => [...tree.terminals.values()])[0];
      const screen = () =>
        terminal()
          ?.session.grid?.lines.map((line) => line.map((c) => c.text).join(""))
          .join("\n") ?? "";
      await j.until("terminal prompt", () => screen().includes("$"));
      await Bun.sleep(800);
      j.focusWindow();
      j.text(TEXT_INPUT, "echo native-terminal");
      j.key("Enter");
      await j.until("shell echo", () => screen().split("native-terminal").length >= 3);
      j.text(TEXT_EDITING, "にほ", 2);
      await Bun.sleep(100);
      expect(j.desktop.renderer.host.renderer.editingTarget()?.composing).toBe(true);
      j.text(TEXT_EDITING, "");
      j.text(TEXT_INPUT, "echo 日本");
      j.key("Enter");
      await j.until("Unicode shell echo", () => screen().split("日本").length >= 3);
      expect(j.desktop.renderer.host.renderer.editingTarget()?.composing).toBe(false);
      j.text(
        TEXT_INPUT,
        "printf '\\033[31mRED\\033[0m\\n\\033]133;A\\007prompt\\n\\033]133;D;7\\007'",
      );
      j.key("Enter");
      await j.until(
        "prompt mark",
        () => terminal()?.session.grid?.marks.some((mark) => mark.exit === 7) ?? false,
      );
      await j.capture(process.env.YORE_NATIVE_TERMINAL_SCREENSHOTS, "terminal-native");
    } finally {
      await j.dispose();
    }
  },
  30000,
);
