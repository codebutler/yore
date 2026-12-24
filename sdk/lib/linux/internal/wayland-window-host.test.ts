import { afterEach, expect, test } from "bun:test";
import {
  bindClipboardHost,
  installPortableLinkClipboard,
  type ClipboardData,
} from "../../../platform/clipboard.ts";
import { copyImage } from "../../../system/clipboard.ts";
import { lastCopiedData, rememberCopied } from "../../../system/clipboard/internal/clipboard.ts";
import { Canvas, Window } from "../../../gui/toolkit.ts";
import { RecordingRenderer } from "../../../gui/widget-kernel.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import {
  onRolledUpChange,
  readHostWaylandClipboard,
  surfaceFor,
  windowPresented,
  writeHostWaylandClipboard,
} from "./wayland-window-host.ts";

const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x22, 0x33]);
const cleanup: Array<() => void> = [];

afterEach(() => {
  for (const stop of cleanup.splice(0).reverse()) stop();
  rememberCopied("");
});

test("readHostWaylandClipboard falls back to mirrored Yore copyImage(png) when OS clipboard read is denied", async () => {
  cleanup.push(
    bindClipboardHost({
      readText: () => Promise.resolve(null),
      writeText: () => Promise.resolve(true),
      readImage: () => Promise.resolve(null),
      writeImage: () => Promise.resolve(true),
      readData: () => Promise.resolve(null),
    }),
  );

  await copyImage(VALID_PNG);
  expect(await readHostWaylandClipboard()).toEqual({ mimes: { "image/png": VALID_PNG } });
});

test("writeHostWaylandClipboard applies portable link rewriting, mirrors multi-MIME snapshot, and drops invalid payloads", async () => {
  const written: ClipboardData[] = [];
  const copiedTexts: string[] = [];
  cleanup.push(
    bindClipboardHost({
      readText: () => Promise.resolve(null),
      writeText: () => Promise.resolve(true),
      readImage: () => Promise.resolve(null),
      writeImage: () => Promise.resolve(true),
      writeData: (data) => {
        written.push(data);
        return Promise.resolve(true);
      },
    }),
  );
  cleanup.push(
    installPortableLinkClipboard({
      isInternal: (t) => t.startsWith("help://"),
      toExternal: (t) => `https://yore.test/#link=${encodeURIComponent(t)}`,
      fromExternal: () => null,
      onCopied: (t) => copiedTexts.push(t),
    }),
  );

  // Invalid PNG-only payload is rejected before reaching the host clipboard.
  await writeHostWaylandClipboard({ mimes: { "image/png": new Uint8Array([0, 1, 2]) } });
  expect(written).toEqual([]);

  // Valid rich + PNG payload rewrites internal links and updates mirror once.
  await writeHostWaylandClipboard({
    text: "help://linux",
    html: "<b>help://linux</b>",
    mimes: { "image/png": VALID_PNG },
  });
  expect(written).toHaveLength(1);
  expect(written[0]).toEqual({
    text: "https://yore.test/#link=help%3A%2F%2Flinux",
    html: "https://yore.test/#link=help%3A%2F%2Flinux",
    mimes: { "image/png": VALID_PNG },
  });
  expect(copiedTexts).toEqual(["help://linux"]);
  expect(lastCopiedData()).toEqual({
    text: "help://linux",
    html: "<b>help://linux</b>",
    mimes: { "image/png": VALID_PNG },
  });
});

test("a held picture has its own size at its corner, and then fills the window as before", () => {
  const canvas = new Canvas().wFull().hFull();
  const filling = JSON.stringify(canvas.state.layout);
  const surface = surfaceFor(canvas);
  surface.hold({ width: 300, height: 200, side: "right", end: "top" });
  expect(canvas.state.layout).toMatchObject({
    position: "absolute",
    width: { unit: "px", value: 300 },
    height: { unit: "px", value: 200 },
    right: { unit: "px", value: 0 },
    top: { unit: "px", value: 0 },
  });
  expect(canvas.state.layout.left).toBeUndefined();
  surface.hold(null);
  expect(JSON.stringify(canvas.state.layout)).toBe(filling);
});

test("a window's program hears that it is rolled up and down without a press on its titlebar", () => {
  const win = new Window({ frame: { name: "guest" } });
  const mounted = widgetKernel(win).mount(new RecordingRenderer(), "desktop");
  windowSystem(win).reveal(false);
  const heard: boolean[] = [];
  const stop = onRolledUpChange(win, () => heard.push(windowPresented(win)));
  expect(heard).toEqual([]);
  windowSystem(win).toggleCollapse();
  windowSystem(win).applyFrameState({ active: true });
  windowSystem(win).toggleCollapse();
  expect(heard).toEqual([false, true]);
  stop();
  windowSystem(win).toggleCollapse();
  expect(heard).toHaveLength(2);
  mounted.dispose();
});
