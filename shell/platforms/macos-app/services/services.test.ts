// The macOS app's optional bindings, each on its own.

import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLink } from "../../../../sdk/platform/link-opener.ts";
import { bunRealFileOperations } from "../../../../sdk/platform/native/real-files.ts";
import { bindFileSystem } from "../../../../sdk/system/files/internal/files-binding.ts";
import { createRealFileSystem } from "../../../../sdk/system/files/internal/real-file-system.ts";
import { recordingWindowEnvironment } from "../../../../sdk/gui/test-environment.ts";
import { testHostPlatform } from "../../../test-host-platform.ts";
import type { SingleAppHost } from "../runtime.ts";
import bindLinkOpener from "./link-opener.ts";
import bindPdf from "./pdf.ts";
import bindWorkers from "./workers.ts";
import { pdfEngine, pdfEngineBound, PdfOpenError } from "../../../../sdk/platform/pdf.ts";
import { placeDroppedFiles } from "./external-files.ts";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function hostWith(openHttp: (url: string) => void, ffiLibrary?: string): SingleAppHost {
  const screen = recordingWindowEnvironment();
  cleanups.push(() => {
    screen.environment.dispose();
  });
  return {
    environment: screen.environment,
    platform: {
      ...testHostPlatform({ isApple: true }).platform,
      openHttp(url) {
        openHttp(url);
        return Promise.resolve({ disposition: "delegated", target: "external-os" });
      },
    },
    clipboard: null,
    ...(ffiLibrary ? { ffiLibrary } : {}),
    audio: null,
    platformName: "macos-app",
    provide: () => () => {},
  };
}

test("the link opener sends a web address to the Mac's browser, until it is released", async () => {
  const opened: string[] = [];
  const release = await bindLinkOpener(hostWith((url) => opened.push(url)));
  openLink("https://example.com/");
  expect(opened).toEqual(["https://example.com/"]);
  await release();
  expect(() => {
    openLink("https://example.com/");
  }).toThrow("Link opener is not bound");
});

test("a dropped file keeps its own path; one with none is copied to the Desktop", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "yore-drop-")));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const desktop = join(root, "Desktop");
  const files = createRealFileSystem({
    ops: { ...bunRealFileOperations(() => Promise.resolve(null)), homeDirectory: () => root },
    appDataRoot: join(root, "support"),
  });
  cleanups.push(bindFileSystem(files));
  await files.mkdir(desktop);
  const bytes = new TextEncoder().encode("hello");
  const paths = await placeDroppedFiles(
    [
      { name: "kept.txt", mime: "text/plain", bytes, path: "/Users/someone/kept.txt" },
      { name: "note.txt", mime: "text/plain", bytes },
      { name: "folder", children: [{ name: "inner.txt", mime: "text/plain", bytes }] },
    ],
    () => desktop,
  );
  expect(paths[0]).toBe("/Users/someone/kept.txt");
  expect(paths[1]).toBe(join(desktop, "note.txt"));
  expect(await readFile(join(desktop, "note.txt"), "utf8")).toBe("hello");
  expect((await stat(join(desktop, "folder"))).isDirectory()).toBe(true);
  expect(await readFile(join(desktop, "folder", "inner.txt"), "utf8")).toBe("hello");
});

test("without a native library to load, the PDF engine stays unbound", async () => {
  const release = await bindPdf(hostWith(() => {}));
  expect(pdfEngineBound()).toBe(false);
  await release();
});

// The PDF engine over a real native library built with yore-native's
// `pdfkit` feature (the packaged libyore-skia.dylib, or engine.test.ts's
// cargo build): YORE_PDFKIT_LIBRARY names it. Its worker comes from the
// workers binding, which a packaged app reaching the PDF seam also gets.
const pdfkitLibrary = process.env["YORE_PDFKIT_LIBRARY"];
test.skipIf(process.platform !== "darwin" || !pdfkitLibrary)(
  "the PDF binding opens, draws and searches with PDFKit, asks for a password, and stops its worker",
  async () => {
    const releaseWorkers = await bindWorkers(hostWith(() => {}));
    cleanups.push(releaseWorkers);
    const release = await bindPdf(hostWith(() => {}, pdfkitLibrary));
    const engine = pdfEngine();
    const welcome = await readFile(join(import.meta.dir, "../../../../documents/welcome.pdf"));
    const doc = await engine.open(new Uint8Array(welcome), {
      password: () => Promise.resolve(null),
    });
    expect(doc.pageSizes).toHaveLength(2);
    const raster = await engine.rasterize(doc.id, 0, 2);
    expect([raster.width, raster.height]).toEqual([1224, 1584]);
    const runs = await engine.textRuns(doc.id, 0);
    expect(runs.map((run) => run.text).join("")).toBe(await doc.pageText(0));
    doc.close();

    const locked = new Uint8Array(
      await readFile(join(import.meta.dir, "../../../../test-fixtures/pdf/locked-welcome.pdf")),
    );
    const asked: boolean[] = [];
    const opened = await engine.open(locked, {
      password: (retry) => {
        asked.push(retry);
        return Promise.resolve(retry ? "secret" : "wrong");
      },
    });
    expect(asked).toEqual([false, true]);
    expect((await opened.pageText(0)).includes("Welcome to Viewer")).toBe(true);
    const refused = await engine.open(locked, { password: () => Promise.resolve(null) }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(PdfOpenError);
    expect((refused as PdfOpenError).reason).toBe("password");

    await release();
    expect(pdfEngineBound()).toBe(false);
    expect(
      await engine.rasterize(opened.id, 0, 1).catch((error: unknown) => String(error)),
    ).toContain("not open");
  },
  60_000,
);
