// Extract each Wine catalog program's own executable icon into a small PNG.
// Run with bun; downloads use the same preview proxy as the catalog itself.
import { createRequire } from "node:module";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { WINE_DEMOS } from "../apps/wine/catalog.ts";
import { WINE_LOCAL_DEMOS } from "../apps/wine/catalog-local.ts";

const require = createRequire(import.meta.url);
const {
  extractIconRgba,
  extractIcoFileRgba,
} = require("../vendor/wine-assembly/lib/resources-icon.js");
const root = resolve(import.meta.dir, "..");
const output = join(root, "apps/wine/icons");
const previewBase = "https://pc-previews.eric-c6b.workers.dev/wine-assembly/";
const demos = [...WINE_LOCAL_DEMOS, ...WINE_DEMOS];
const stockIcon = extractIcoFileRgba(
  await readFile(join(root, "vendor/wine-assembly/icons/system/oic_sample.ico")),
);
if (!stockIcon) throw new Error("Cannot decode the stock Windows program icon");
await mkdir(output, { recursive: true });

const failures = [];
const pending = [...demos];
await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (;;) {
      const demo = pending.shift();
      if (!demo) return;
      try {
        const bytes = demo.localBase
          ? await readFile(fileURLToPath(new URL(demo.exe, demo.localBase)))
          : new Uint8Array(
              await (async () => {
                const response = await fetch(previewBase + demo.exe);
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                return response.arrayBuffer();
              })(),
            );
        // An executable without RT_GROUP_ICON appears with the runtime's
        // stock IDI_APPLICATION icon; keep that fallback for those demos.
        const embeddedIcon = extractIconRgba(bytes);
        const icon = embeddedIcon ?? stockIcon;
        const png = new PNG({ width: icon.w, height: icon.h });
        png.data.set(icon.pixels);
        await writeFile(join(output, `${demo.id}.png`), PNG.sync.write(png));
        console.log(`${demo.id}: ${embeddedIcon ? "embedded" : "stock"} ${icon.w}×${icon.h}`);
      } catch (error) {
        failures.push(`${demo.id}: ${error.message}`);
        console.warn(`${demo.id}: ${error.message}`);
      }
    }
  }),
);
console.log(`${demos.length - failures.length}/${demos.length} catalog icons written`);
if (failures.length) console.log(failures.join("\n"));
