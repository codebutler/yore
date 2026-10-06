import { fileURLToPath } from "node:url";
import { createNativeRenderer } from "./desktop.ts";
import { Window, CodeEditor } from "../../sdk/gui/toolkit.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";

// Diagnostic surface profile, not a physical input or application-journey test.
// Run with the verified FFI library and the named native test profile's TMPDIR.
const library = process.env.YORE_SKIA_FFI_LIBRARY;
if (!library) throw new Error("YORE_SKIA_FFI_LIBRARY is required");
let operations: { operation: string; duration: number }[] = [];
const host = await createNativeRenderer({
  library,
  repository: fileURLToPath(new URL("../../", import.meta.url)),
  preferences: {
    read: () => ({ palette: themePalette("light"), colorScheme: "light", reducedMotion: true }),
    subscribe: () => () => {},
  },
  links: { open: () => {} },
  trace(record) {
    if (
      record.kind === "native-operation" &&
      typeof record.operation === "string" &&
      record.operation.startsWith("paragraph.") &&
      typeof record.duration === "number"
    )
      operations.push({ operation: record.operation, duration: record.duration });
  },
});

async function ready(): Promise<void> {
  const deadline = performance.now() + 2000;
  while (host.window.poll().inFlight >= 2) {
    if (performance.now() > deadline) throw new Error("Metal frame capacity did not retire");
    await Bun.sleep(5);
  }
}

try {
  const editor = new CodeEditor().grow().lineNumbers();
  const win = new Window({ frame: { name: "Text layout profile", width: 640, height: 480 } })
    .flexCol()
    .children([editor]);
  const mount = host.host.environment.mount(win);
  try {
    win.reveal(false);
    win.applyFrameState({ active: true });
    editor.focus();
    await ready();
    host.scheduler.advance(16);
    for (const wrapped of [false, true]) {
      for (const length of [10000, 100000, 1000000]) {
        const source = "var item = 123456789; ".repeat(Math.ceil(length / 21)).slice(0, length);
        // Exclude waiting for an earlier frame from this operation's duration.
        await ready();
        operations = [];
        const start = performance.now();
        editor.lineWrap(wrapped).doc(source).language(null);
        const documentMs = performance.now() - start;
        host.scheduler.advance(16);
        const elapsedMs = performance.now() - start;
        const surface = host.host.renderer.tree(win.frameId()).editor(editor.id);
        await surface.layoutsSettled();
        await ready();
        host.scheduler.advance(16);
        const settledMs = performance.now() - start;
        console.log(
          JSON.stringify({
            fixture: "single-line",
            wrapped,
            documentUnits: source.length,
            documentMs,
            elapsedMs,
            settledMs,
            operations,
          }),
        );
      }
    }
  } finally {
    mount.dispose();
  }
} finally {
  await host.dispose();
  await host.host.environment.retirement.settled();
}
if (host.native.resources !== 0) throw new Error("Native layout profile retained resources");
console.log(JSON.stringify({ resources: host.native.resources }));
