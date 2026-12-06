// Extract each Wine catalog program's own executable icon into a small PNG.
// Run with bun; downloads use the same preview proxy as the catalog itself.
import { createRequire } from "node:module";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { WINE_DEMOS } from "../apps/berrrywine/catalog.ts";
import { WINE_LOCAL_DEMOS } from "../apps/berrrywine/catalog-local.ts";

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
/** @type {unknown} */ const extractor = require("../vendor/berrry-wine/lib/resources-icon.js");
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
const output = join(root, "apps/berrrywine/icons");
const previewBase = "https://pc-previews.eric-c6b.workers.dev/wine-assembly/";
const demos = [...WINE_LOCAL_DEMOS, ...WINE_DEMOS];
// A program without an icon of its own shows its family's: the DirectX SDK
// samples the SDK's directx.ico (apps/berrrywine/icons/sources/README.md). Any
// other program falls back to the runtime's stock IDI_APPLICATION icon.
/** @type {Record<string, string>} */
const GROUP_FALLBACK_ICONS = { "DirectX SDK Samples": "sources/directx.ico" };
/** @type {Map<string, NonNullable<ReturnType<typeof extractIcoFileRgba>>>} */
const groupFallbacks = new Map();
for (const [group, file] of Object.entries(GROUP_FALLBACK_ICONS)) {
  const icon = extractIcoFileRgba(await readFile(join(root, "apps/berrrywine/icons", file)));
  if (!icon) throw new Error(`Cannot decode ${file}`);
  groupFallbacks.set(group, icon);
}
const only = process.argv.includes("--missing")
  ? new Set(demos.map((d) => d.id).filter((id) => !existsSync(join(output, `${id}.png`))))
  : null;

/** The host publishes a path with spaces under its space-free name. */
/** @param {string} path */
async function remote(path) {
  /** @param {string} p */
  const url = (p) => previewBase + p.split("/").map(encodeURIComponent).join("/");
  let response = await fetch(url(path));
  if (response.status === 404 && path.includes(" "))
    response = await fetch(url(path.replace(/ /g, "_")));
  if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
  return new Uint8Array(await response.arrayBuffer());
}
const stockIcon = extractIcoFileRgba(
  await readFile(join(root, "vendor/berrry-wine/icons/system/oic_sample.ico")),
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
      if (only && !only.has(demo.id)) continue;
      try {
        // A catalog .ico wins; otherwise the exe's own RT_GROUP_ICON;
        // otherwise its group's fallback, then the stock icon.
        const embeddedIcon = demo.iconFile
          ? extractIcoFileRgba(await remote(demo.iconFile))
          : extractIconRgba(
              demo.localBase
                ? await readFile(fileURLToPath(new URL(demo.exe, demo.localBase)))
                : await remote(demo.exe),
            );
        const fallback = groupFallbacks.get(demo.group);
        const icon = embeddedIcon ?? fallback ?? stockIcon;
        const png = new PNG({ width: icon.w, height: icon.h });
        png.data.set(icon.pixels);
        await writeFile(join(output, `${demo.id}.png`), PNG.sync.write(png));
        console.log(
          `${demo.id}: ${embeddedIcon ? "embedded" : fallback ? "group" : "stock"} ${String(icon.w)}×${String(icon.h)}`,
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
