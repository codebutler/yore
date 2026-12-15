import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { bindWorkerHost } from "../../worker-host.ts";
import { nativeWorkerHost } from "../worker-host.ts";
import { PdfOpenError } from "../../pdf.ts";
import { createPdfKitEngine } from "./engine.ts";

test.skipIf(process.platform !== "darwin")(
  "PDFKit worker opens, extracts, draws and closes a real PDF",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "yore-pdfkit-"));
    const library =
      process.env.YORE_PDFKIT_LIBRARY ?? join(directory, "release/libyore_native.dylib");
    if (!process.env.YORE_PDFKIT_LIBRARY) {
      const manifest = new URL("../yore-native/Cargo.toml", import.meta.url).pathname;
      const built = spawnSync(
        "cargo",
        [
          "rustc",
          "--release",
          "--locked",
          "--manifest-path",
          manifest,
          "--no-default-features",
          "--features",
          "pdfkit",
          "--crate-type",
          "cdylib",
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            CARGO_TARGET_DIR: directory,
            MACOSX_DEPLOYMENT_TARGET: "14.0",
          },
        },
      );
      expect(built.status, built.stderr).toBe(0);
    }
    const release = bindWorkerHost(nativeWorkerHost);
    const owner = createPdfKitEngine(library);
    try {
      const bytes = readFileSync(new URL("../../../../documents/welcome.pdf", import.meta.url));
      let passwordRequests = 0;
      const doc = await owner.engine.open(bytes, {
        password: () => {
          return fixturePromise(() => {
            passwordRequests++;
            return null;
          });
        },
      });
      expect(passwordRequests).toBe(0);
      expect(doc.pageSizes).toHaveLength(2);
      expect(doc.pageSizes[0]).toEqual({ width: 612, height: 792 });
      expect((await doc.pageText(0)).includes("Welcome to Viewer")).toBe(true);
      const runs = await owner.engine.textRuns(doc.id, 0);
      expect(runs.map((run) => run.text).join("")).toBe(await doc.pageText(0));
      expect(runs.some((run) => run.width > 0 && run.height > 0)).toBe(true);
      expect(Array.isArray(await doc.outline())).toBe(true);
      const raster = await owner.engine.rasterize(doc.id, 0, 0.25);
      expect(raster.width).toBe(153);
      expect(raster.height).toBe(198);
      expect(raster.data.length).toBe(153 * 198 * 4);
      expect(raster.data.some((value) => value !== 0)).toBe(true);
      const dark = [0, 0];
      for (let y = 0; y < raster.height; y++)
        for (let x = 0; x < raster.width; x++) {
          const pixel = (y * raster.width + x) * 4;
          if (raster.data[pixel + 3] > 128 && raster.data[pixel] < 128)
            dark[y < raster.height / 2 ? 0 : 1]++;
        }
      expect(dark[0]).toBeGreaterThan(dark[1] * 2);
      expect((await doc.pageText(0)).includes("Welcome to Viewer")).toBe(true);
      {
        expect(
          owner.engine.open(new Uint8Array(0), { password: () => fixturePromise(() => null) }),
        ).rejects.toBeInstanceOf(PdfOpenError);
        await Promise.resolve();
      }
      doc.close();
      {
        expect(owner.engine.textRuns(doc.id, 0)).rejects.toThrow("not open");
        await Promise.resolve();
      }
    } finally {
      await owner.dispose();
      await release();
      rmSync(directory, { recursive: true, force: true });
    }
  },
  120_000,
);
