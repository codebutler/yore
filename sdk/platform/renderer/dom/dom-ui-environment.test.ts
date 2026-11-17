import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";

test("browser imports leave an explicitly selected recording environment intact", () => {
  // A fresh process is required: another test may already have imported the renderer.
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      `
    import { TestWidgetNode } from "./sdk/gui/internal/test-widget-node.ts";
    import { RecordingRenderer } from "./sdk/gui/widget-kernel.ts";
    import { UiEnvironment } from "./sdk/platform/ui-environment.ts";
    import { ManualUiScheduler } from "./sdk/platform/ui-scheduler.ts";
    import { UiKeyboard } from "./sdk/platform/ui-keyboard.ts";
    import { themePalette } from "./sdk/platform/theme-palette.ts";
    const renderer = new RecordingRenderer();
    const scheduler = new ManualUiScheduler(), keyboard = new UiKeyboard();
    const environment = new UiEnvironment({
      geometry: { read: () => ({width: 100, height: 100, scale: 1}), subscribe: () => () => {} },
      preferences: { read: () => ({palette: themePalette("light"), colorScheme: "light", reducedMotion: true}), subscribe: () => () => {} },
      scheduler, keyboard,
      assets: { read: async () => { throw new Error("No assets"); } },
      fonts: { ready: async () => {} },
    }, (root, owner) => root.mount(renderer, "recording", owner), () => { scheduler.dispose(); keyboard.dispose(); });
    await import("./sdk/platform/renderer/dom/dom-ui-environment.ts");
    environment.mount(new TestWidgetNode("box"));
    environment.dispose();
    console.log(JSON.stringify({calls: renderer.mounts.length, document: typeof document, window: typeof window}));
    process.exit(0);
  `,
    ],
    { cwd: new URL("../../../../", import.meta.url), encoding: "utf8", timeout: 10000 },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    calls: 1,
    document: "undefined",
    window: "undefined",
  });
});
