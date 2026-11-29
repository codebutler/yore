import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { TEXT_INPUT, TEXT_EDITING, startPageJourney } from "./page-journey.ts";
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

gpu(
  "Terminal runs the shell on native Skia with SDL text, keys and IME",
  async () => {
    const j = await startPageJourney(
      required(library, "scripts/native/terminal-gpu.test.ts:9"),
      "terminal-gpu",
    );
    try {
      await j.desktop.ready;
      await (await import("../../sdk/system/apps.ts")).openApp("terminal");
      const terminal = () =>
        j
          .trees()
          .flatMap((tree) => [...tree.terminals.values()])
          .at(0);
      const screen = () =>
        terminal()
          ?.session.grid?.lines.map((line) =>
            line
              .filter((c) => c.width > 0)
              .map((c) => c.text)
              .join(""),
          )
          .join("\n") ?? "";
      const inputTrace: unknown[] = [];
      const until = async (what: string, ready: () => boolean) => {
        try {
          await j.until(what, ready);
        } catch (error) {
          console.error("Terminal native input state", {
            waitingFor: what,
            inputTrace,
            screen: screen(),
            editing: j.desktop.renderer.host.renderer.editingTarget(),
            trees: j
              .trees()
              .filter((t) => t.terminals.size)
              .map((t) => ({
                focus: t.focus,
                active: t.active,
                visible: t.visible,
                terminals: [...t.terminals.keys()],
              })),
          });
          await j.capture(process.env.YORE_NATIVE_TERMINAL_SCREENSHOTS, "terminal-native-failure");
          throw error;
        }
      };
      await until("terminal prompt", () => screen().includes("$"));
      await Bun.sleep(800);
      j.focusWindow();
      const port = required(terminal(), "scripts/native/terminal-gpu.test.ts:50");
      const onData = port.session.events.onData;
      if (
        !Reflect.set(port.session.events, "onData", (bytes: Uint8Array) => {
          inputTrace.push({
            type: "data",
            bytes: [...bytes],
            text: new TextDecoder().decode(bytes),
          });
          onData(bytes);
        })
      )
        throw new TypeError("Terminal data observer is not writable");
      const textInput = port.textInput.bind(port);
      port.textInput = (text, preedit, paste) => {
        inputTrace.push({ type: "text", text, preedit, paste });
        textInput(text, preedit, paste);
      };
      j.text(TEXT_INPUT, "echo native-terminal");
      j.key("Enter");
      await until("shell echo", () => screen().split("native-terminal").length >= 3);
      j.text(TEXT_EDITING, "にほ", 2);
      await Bun.sleep(100);
      expect(j.desktop.renderer.host.renderer.editingTarget()?.composing).toBe(true);
      j.text(TEXT_EDITING, "");
      j.text(TEXT_INPUT, "echo 日本");
      j.key("Enter");
      await until("Unicode shell echo", () => screen().split("日本").length >= 3);
      expect(j.desktop.renderer.host.renderer.editingTarget()?.composing).toBe(false);
      j.text(
        TEXT_INPUT,
        "printf '\\033[31mRED\\033[0m\\n\\033]133;A\\007prompt\\n\\033]133;D;7\\007'",
      );
      j.key("Enter");
      await until(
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
