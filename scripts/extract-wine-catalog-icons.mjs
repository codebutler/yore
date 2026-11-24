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
/** @typedef {{w:number,h:number,pixels:Uint8Array|Uint8ClampedArray}} ExtractedIcon */
/** @param {unknown} value @returns {value is ExtractedIcon} */
function isIcon(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    "w" in value &&
    typeof value.w === "number" &&
    "h" in value &&
    typeof value.h === "number" &&
    "pixels" in value &&
    (value.pixels instanceof Uint8Array || value.pixels instanceof Uint8ClampedArray)
  );
}
/** @type {unknown} */ const extractor = require("../vendor/wine-assembly/lib/resources-icon.js");
if (extractor === null || typeof extractor !== "object")
  throw new TypeError("Wine icon extractor module missing");
/** @param {string} name @param {Uint8Array} bytes */
function extract(name, bytes) {
  /** @type {unknown} */ const fn = Reflect.get(extractor, name);
  if (typeof fn !== "function") throw new TypeError(`Wine icon extractor has no ${name}`);
  /** @type {unknown} */ const icon = Reflect.apply(fn, undefined, [bytes]);
  if (icon == null) return null;
  if (!isIcon(icon)) throw new TypeError(`Wine ${name} returned an invalid RGBA icon`);
  return icon;
}
/** @param {Uint8Array} bytes */
const extractIconRgba = (bytes) => extract("extractIconRgba", bytes);
/** @param {Uint8Array} bytes */
const extractIcoFileRgba = (bytes) => extract("extractIcoFileRgba", bytes);
const root = resolve(import.meta.dir, "..");
const output = join(root, "apps/wine/icons");
const previewBase = "https://pc-previews.eric-c6b.workers.dev/wine-assembly/";
// `--only id,id` regenerates just those catalog entries (a newly added demo).
const onlyAt = process.argv.indexOf("--only");
const only = onlyAt >= 0 ? new Set((process.argv[onlyAt + 1] ?? "").split(",")) : null;
const demos = [...WINE_LOCAL_DEMOS, ...WINE_DEMOS].filter((demo) => !only || only.has(demo.id));
if (only && demos.length !== only.size) throw new Error("--only names an unknown catalog id");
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
                if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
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
        console.log(
          `${demo.id}: ${embeddedIcon ? "embedded" : "stock"} ${String(icon.w)}×${String(icon.h)}`,
        );
      } catch (error) {
        failures.push(`${demo.id}: ${error instanceof Error ? error.message : String(error)}`);
        console.warn(`${demo.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }),
);
console.log(
  `${String(demos.length - failures.length)}/${String(demos.length)} catalog icons written`,
);
if (failures.length) console.log(failures.join("\n"));
