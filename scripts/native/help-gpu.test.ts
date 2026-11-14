import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { startPageJourney } from "./page-journey.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

gpu(
  "Help opens, navigates and paints docs, a code example and the generated reference on native Skia",
  async () => {
    const j = await startPageJourney(
      required(library, "scripts/native/help-gpu.test.ts:10"),
      "help-gpu",
    );
    const shown = (text: string) => !!j.find((content) => content.text === text);
    const contains = (text: string) =>
      !!j.find((content) => typeof content.text === "string" && content.text.includes(text));
    const codeExamples = () => {
      const examples: string[] = [];
      for (const tree of j.trees())
        tree.scene.walk((node) => {
          if (node.kind === "code-editor" && node.state.content.codeEditor?.readOnly)
            examples.push(node.state.content.codeEditor.document);
        });
      return examples;
    };
    try {
      const help = await (await import("../../sdk/system/apps.ts")).loadAppModule("help");
      await help.show?.({ topic: "wren" });
      await j.until("Wren article", () => contains("Wren is the scripting language"));
      expect(codeExamples().some((source) => source.includes("class Greeter"))).toBe(true);

      // Follow a visible Contents row with the real SDL pointer path.
      const row = j.find((content) => content.text === "App Classes");
      expect(row).not.toBeNull();
      const x = required(row, "scripts/native/help-gpu.test.ts:32").rect.left + 15;
      const y =
        required(row, "scripts/native/help-gpu.test.ts:33").rect.top +
        required(row, "scripts/native/help-gpu.test.ts:33").rect.height / 2;
      j.mouse(0x400, x, y);
      j.mouse(0x401, x, y);
      j.mouse(0x402, x, y);
      await j.until("App Classes article", () => shown("Help — App Classes"));
      expect(shown("App Classes")).toBe(true);

      // This 4+ MiB catalog must come from mounted assets, not the bounded
      // per-process text reader used for ordinary markdown pages.
      await help.show?.({ topic: "ref" });
      await j.until("generated API reference", () =>
        contains("Every public module of the Yore SDK"),
      );
      await j.until("API reference window title", () => shown("Help — API Reference"));
      expect(contains("does not have it yet")).toBe(false);

      await help.show?.({ topic: "doc:docs/cross-app-scripting.md" });
      await j.until("developer documentation", () => contains("Cross-app scripting"));
      await Bun.sleep(700); // opening effect reaches the presented frame
      const screenshot = j.desktop.renderer.screenshot();
      expect(screenshot.byteLength).toBeGreaterThan(1_000);
      if (process.env.YORE_NATIVE_HELP_SCREENSHOT)
        await Bun.write(process.env.YORE_NATIVE_HELP_SCREENSHOT, screenshot);
    } finally {
      await j.dispose();
    }
  },
  30_000,
);
