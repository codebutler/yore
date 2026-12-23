// MilkDrop's presets as its engine on Linux has them: the pack, and beside it
// the pictures in it, which projectM reads as files.
//   bun stage-presets.ts <folder>
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { decodePresetPack } from "../../../sdk/lib/milkdrop/preset-pack.ts";

const [folder] = process.argv.slice(2);
if (!folder) throw new Error("usage: stage-presets.ts <folder>");
const pack = fileURLToPath(
  new URL("../../../vendor/projectm/cream-of-the-crop.pack", import.meta.url),
);
mkdirSync(join(folder, "textures"), { recursive: true });
cpSync(pack, join(folder, basename(pack)));
for (const { path, bytes } of decodePresetPack(gunzipSync(readFileSync(pack))).textures)
  writeFileSync(join(folder, "textures", basename(path)), bytes);
