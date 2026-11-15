// Native app-catalog sweep (#1264): open every catalog entry on the real
// SDL/Metal desktop, one at a time, and record what happened — windows
// shown, a Skia refusal, a crash, console errors — with a screenshot of the
// desktop for each. Evidence for acceptance, not acceptance itself: a window
// that paints still has to be looked at and used.
//
//   YORE_SKIA_FFI_LIBRARY=<.../libyore-skia.dylib> \
//     bun scripts/native/app-catalog-sweep.ts <out-dir> [--apps id,id] [--kinds app,wallpaper]
//
// Writes <out-dir>/<id>.png and <out-dir>/report.json, and prints one line
// per entry.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startPageJourney } from "./page-journey.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
if (!library) throw new Error("Set YORE_SKIA_FFI_LIBRARY to the built libyore-skia.dylib");
const out = process.argv[2];
if (!out) throw new Error("Usage: app-catalog-sweep.ts <out-dir> [--apps id,…] [--kinds kind,…]");
const flag = (name: string) => {
  const index = process.argv.indexOf(name);
  return index > 0 ? process.argv[index + 1]?.split(",").filter(Boolean) : undefined;
};
const only = flag("--apps");
const kinds = flag("--kinds") ?? ["app", "wallpaper", "saver"];
await mkdir(out, { recursive: true });

interface Entry {
  id: string;
  label: string;
  kind: string;
  windows: number;
  titles: string[];
  refused: string[];
  errors: string[];
  openError: string | null;
  openMs: number;
  captureError: string | null;
}

const bucket: { lines: string[] } = { lines: [] };
const text = (args: unknown[]) =>
  args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : String(a))).join(" ");
for (const level of ["warn", "error"] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    bucket.lines.push(`${level}: ${text(args)}`.slice(0, 400));
    original(...args);
  };
}

const j = await startPageJourney(library, "catalog-sweep");
const report: Entry[] = [];
try {
  const apps = await import("../../sdk/system/apps.ts");
  const catalog = kinds.flatMap((kind) => apps.appsByKind(kind));
  const entries = only ? catalog.filter((entry) => only.includes(entry.id)) : catalog;
  const listOnly = process.argv.includes("--list");
  if (listOnly)
    console.log(`[catalog-list] ${JSON.stringify(entries.map(({ id, kind }) => ({ id, kind })))}`);
  else
    console.log(
      `sweeping ${String(entries.length)} of ${String(catalog.length)} entries (${kinds.join(", ")})`,
    );
  for (const entry of listOnly ? [] : entries) {
    bucket.lines = [];
    const started = performance.now();
    let openError: string | null = null;
    const readOpenError = (): string | null => openError;
    const opened = apps.openApp(entry.id).then(
      () => null,
      (error: unknown) => (openError = text([error])),
    );
    // A wallpaper or saver shows no window: give it the same settle time.
    const deadline = performance.now() + (entry.kind === "app" ? 10_000 : 0);
    while (
      performance.now() < deadline &&
      !readOpenError() &&
      apps.appWindows(entry.id).length === 0 &&
      !bucket.lines.some((line) => line.includes("a window was refused"))
    )
      await Bun.sleep(50);
    await Promise.race([opened, Bun.sleep(2_000)]);
    const openMs = Math.round(performance.now() - started);
    // Opening effects, async content (fonts, images, engines) settle.
    // Flying Toasters spawns beyond the screen edge: its first visible
    // sprite can arrive several seconds after the saver starts.
    await Bun.sleep(entry.kind === "saver" ? 5_000 : 1_500);
    // A locked console presents nothing, and a screenshot then meets
    // presentation backpressure: wait for the queue, and record a capture
    // that never comes rather than abandon the sweep.
    let captureError: string | null = null;
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        await writeFile(join(out, `${entry.id}.png`), j.desktop.renderer.screenshot());
        captureError = null;
        break;
      } catch (error) {
        captureError = text([error]);
        await Bun.sleep(250);
      }
    }
    const windows = apps.appWindows(entry.id);
    const record: Entry = {
      id: entry.id,
      label: entry.label,
      kind: entry.kind,
      windows: windows.length,
      titles: windows.map((w) => {
        try {
          return w.getTitle();
        } catch {
          return "?";
        }
      }),
      refused: bucket.lines.filter((line) => line.includes("a window was refused")),
      errors: [...new Set(bucket.lines.filter((line) => !line.includes("a window was refused")))],
      openError,
      openMs,
      captureError,
    };
    report.push(record);
    const verdict = record.refused.length
      ? "REFUSED"
      : readOpenError()
        ? "OPEN-FAILED"
        : record.windows
          ? record.errors.length
            ? "WINDOW+ERRORS"
            : "WINDOW"
          : entry.kind === "app"
            ? "NO-WINDOW"
            : "NO-WINDOW(visual)";
    console.log(
      `[catalog] ${entry.id.padEnd(22)} ${verdict.padEnd(16)} ${String(openMs).padStart(5)}ms` +
        ` windows=${String(record.windows)} errors=${String(record.errors.length)}` +
        (readOpenError() ? ` open=${String(readOpenError())}` : "") +
        (captureError ? ` capture=${captureError}` : "") +
        (record.refused[0] ? ` ${record.refused[0]}` : ""),
    );
    try {
      apps.killApp(entry.id);
    } catch (error) {
      record.errors.push(`kill: ${text([error])}`);
    }
    // Dismiss what the app left (a refusal alert, a dialog) and let it close.
    for (let n = 0; n < 3; n++) {
      j.key("Escape");
      await Bun.sleep(100);
    }
    await Bun.sleep(300);
  }
} finally {
  await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2));
  await j.dispose();
  console.log("[catalog] desktop disposed");
}
// YoreNet's relay sockets outlive the desktop session in this process.
process.exit(0);
