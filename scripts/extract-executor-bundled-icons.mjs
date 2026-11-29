// Export the actual icon resources from Executor's bundled MacBinary apps.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { PNG } from "pngjs";
import { parseMacBinary } from "../sdk/system/files/internal/plugins/classic-mac/macbinary.ts";
import {
  decodeIconFamily,
  resolveMacIcon,
} from "../sdk/system/files/internal/plugins/classic-mac/mac-icons.ts";

const root = resolve(import.meta.dir, "..");
const output = join(root, "apps/executor/icons");
await mkdir(output, { recursive: true });

/** @param {string} name @param {NonNullable<ReturnType<typeof decodeIconFamily>>} icon */
function writeIcon(name, icon) {
  const png = new PNG({ width: icon.size, height: icon.size });
  png.data.set(icon.rgba);
  return writeFile(join(output, `${name}.png`), PNG.sync.write(png));
}

// The fileless Browser is embedded in Executor itself. Its original resource
// fork is an AppleDouble file; icon family 100 is the filing cabinet.
const browser = await readFile(join(root, "vendor/executor/Browser.ad"));
const header = new DataView(browser.buffer, browser.byteOffset, browser.byteLength);
if (header.getUint32(0) !== 0x00051607) throw new Error("Invalid Browser AppleDouble file");
let browserFork = null;
for (let i = 0; i < header.getUint16(24); i++) {
  const entry = 26 + i * 12;
  if (header.getUint32(entry) !== 2) continue;
  const start = header.getUint32(entry + 4);
  const length = header.getUint32(entry + 8);
  browserFork = browser.subarray(start, start + length);
  break;
}
if (!browserFork) throw new Error("Browser resource fork is missing");
const browserIcon = decodeIconFamily(browserFork, 100);
if (!browserIcon) throw new Error("Browser filing cabinet icon is missing");
await writeIcon("Browser", browserIcon);
console.log(`Browser: ${String(browserIcon.size)}×${String(browserIcon.size)}`);

for (const name of ["TeachText", "Flynn", "MacPaint", "Geomys", "Wallops"]) {
  const bytes = await readFile(join(root, "vendor/executor/apps", `${name}.bin`));
  const header = parseMacBinary(bytes, bytes.length);
  if (!header) throw new Error(`${name}: invalid MacBinary`);
  const fork = bytes.subarray(header.rsrcOffset, header.rsrcOffset + header.rsrcLength);
  const icon = resolveMacIcon(fork, {
    isApp: true,
    hasCustomIcon: !!(header.finderFlags & 0x0400),
  });
  if (!icon) throw new Error(`${name}: no original icon`);
  await writeIcon(name, icon);
  console.log(`${name}: ${String(icon.size)}×${String(icon.size)}`);
}
