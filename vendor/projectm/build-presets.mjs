// Builds vendor/projectm/cream-of-the-crop.pack: every *.milk of the Cream of
// the Crop collection (curated by Jason Fletcher, ISOSCELES), plus the MilkDrop
// texture pack when it packs to <= TEXTURE_BUDGET, in the sdk/lib/milkdrop
// preset-pack layout, gzipped at level 9. Presets that are the same preset
// under two names (a "(1)" copy, a rename, a truncated name) ship once.
//
//   bun vendor/projectm/build-presets.mjs
//
// Both repositories are cloned shallow, read-only, into fresh directories under
// the OS temp dir at the pinned commits below. Override a pin with
// PRESETS_REF / TEXTURES_REF (a full commit SHA), or reuse a checkout with
// PRESETS_DIR / TEXTURES_DIR.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { encodePresetPack } from "../../sdk/lib/milkdrop/preset-pack.ts";

const PRESETS_URL = "https://github.com/projectM-visualizer/presets-cream-of-the-crop";
const PRESETS_SHA = "0180df21f5e0bd39b9060cc5de420ed2f1f9e509";
const TEXTURES_URL = "https://github.com/projectM-visualizer/presets-milkdrop-texture-pack";
const TEXTURES_SHA = "6368812f27bc747b517218fbf89d21d59afce4d9";
/** Textures ship in the pack when they pack to this many bytes or fewer. */
const TEXTURE_BUDGET = 10 * 1024 * 1024;

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, "cream-of-the-crop.pack");
const LICENSE_OUT = join(here, "PRESETS-LICENSE.md");

const cloned = [];

function clone(url, sha) {
  // A fresh empty directory; nothing from the checkout is ever executed.
  const dir = mkdtempSync(join(tmpdir(), "projectm-presets-"));
  cloned.push(dir);
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  git("remote", "add", "origin", url);
  git("fetch", "-q", "--depth", "1", "origin", sha);
  git("checkout", "-q", "FETCH_HEAD");
  return dir;
}

function walk(dir, accept) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, accept));
    else if (accept(entry.name)) out.push(full);
  }
  return out;
}

const posix = (root, file) => relative(root, file).split("\\").join("/");

// Samplers the engine itself provides. A sampler name may carry a filter/wrap
// prefix (fw_ pw_ fc_ pc_); it is stripped before the name is judged, and a
// texture named that way (sampler_fw_clouds) is the file clouds.jpg.
const PREFIX = /^(?:fw|pw|fc|pc)_/;
const BUILTIN =
  /^(?:main|noise_lq|noise_lq_lite|noise_mq|noise_hq|noisevol_lq|noisevol_hq|blur[123]|rand\d\d.*)$/;

/** The texture names a preset's warp/comp shaders sample, lowercased, without extension. */
function referencedTextures(text) {
  const names = new Set();
  for (const line of text.split("\n")) {
    if (!/^(?:warp|comp)_\d+=/.test(line)) continue;
    for (const m of line.matchAll(/\bsampler_(\w+)/g)) {
      const name = m[1].replace(PREFIX, "");
      if (!BUILTIN.test(name)) names.add(name.toLowerCase());
    }
  }
  return names;
}

const presetsDir =
  process.env.PRESETS_DIR ?? clone(PRESETS_URL, process.env.PRESETS_REF ?? PRESETS_SHA);
const texturesDir =
  process.env.TEXTURES_DIR ?? clone(TEXTURES_URL, process.env.TEXTURES_REF ?? TEXTURES_SHA);

const allPresets = walk(presetsDir, (n) => n.endsWith(".milk"))
  .map((file) => ({
    path: posix(presetsDir, file),
    kind: "preset",
    bytes: new Uint8Array(readFileSync(file)),
  }))
  .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

/** What projectM reads from a preset: its lines trimmed, blanks, the
 *  `[preset00]` header and the `fRating` line (a rating, not a look) left out. */
function presetContent(bytes) {
  return new TextDecoder()
    .decode(bytes)
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/^\[preset/i.test(line) && !/^fRating=/i.test(line))
    .join("\n");
}

const baseName = (path) => path.replace(/^.*\//, "").replace(/\.milk$/i, "");

/** Which of two names for one preset to keep: not a "(1)"-style copy, then
 *  the longer name (the shorter is usually a truncation), then path order. */
function betterName(a, b) {
  const copy = (p) => (/\(\d+\)$/.test(baseName(p).trim()) ? 1 : 0);
  if (copy(a.path) !== copy(b.path)) return copy(a.path) < copy(b.path) ? a : b;
  if (baseName(a.path).length !== baseName(b.path).length)
    return baseName(a.path).length > baseName(b.path).length ? a : b;
  return a.path < b.path ? a : b;
}

const byContent = new Map();
for (const preset of allPresets) {
  const key = createHash("sha256").update(presetContent(preset.bytes)).digest("hex");
  const kept = byContent.get(key);
  byContent.set(key, kept ? betterName(kept, preset) : preset);
}
const keptPaths = new Set([...byContent.values()].map((p) => p.path));
const presets = allPresets.filter((p) => keptPaths.has(p.path));
const duplicates = allPresets.filter((p) => !keptPaths.has(p.path)).map((p) => p.path);

const textureFiles = walk(texturesDir, (n) => /\.(jpe?g|png|tga|bmp|dds)$/i.test(n)).map(
  (file) => ({
    path: posix(texturesDir, file),
    kind: "texture",
    bytes: new Uint8Array(readFileSync(file)),
  }),
);

// Which presets sample a texture, and how many of those the texture pack has.
const have = new Set(
  textureFiles.map((t) =>
    t.path
      .replace(/^.*\//, "")
      .replace(/\.[^.]+$/, "")
      .toLowerCase(),
  ),
);
const decoder = new TextDecoder();
let withTextures = 0;
let missing = 0;
const missingNames = new Map();
for (const p of presets) {
  const names = referencedTextures(decoder.decode(p.bytes));
  if (names.size) withTextures++;
  const absent = [...names].filter((n) => !have.has(n));
  if (absent.length) missing++;
  for (const n of absent) missingNames.set(n, (missingNames.get(n) ?? 0) + 1);
}

const textureRaw = textureFiles.reduce((n, t) => n + t.bytes.length, 0);
const textureBytes = gzipSync(encodePresetPack(textureFiles), { level: 9 }).length;
const includeTextures = textureBytes <= TEXTURE_BUDGET;

const entries = includeTextures ? [...presets, ...textureFiles] : presets;
const raw = encodePresetPack(entries);
const packed = gzipSync(raw, { level: 9 });
writeFileSync(OUT, packed);

// The pack's own notice, verbatim, with the curator credit.
const license = readFileSync(join(presetsDir, "LICENSE.md"), "utf8").trimEnd();
writeFileSync(
  LICENSE_OUT,
  `# Preset pack notice\n\nThe presets in \`cream-of-the-crop.pack\` are the projectM Cream of the Crop collection ` +
    `(${PRESETS_URL}, commit ${process.env.PRESETS_REF ?? PRESETS_SHA}), curated by Jason Fletcher (ISOSCELES).\n\n` +
    `The collection's \`LICENSE.md\`, verbatim:\n\n---\n\n${license}\n`,
);

const mb = (n) => `${(n / 1024 / 1024).toFixed(2)} MB`;
console.log(`${presets.length} presets (${duplicates.length} duplicates dropped)`);
for (const path of duplicates) console.log(`  dropped duplicate: ${path}`);
console.log(
  `${withTextures} presets sample a named texture; ${missing} sample one the texture pack lacks`,
);
console.log(
  `textures: ${textureFiles.length} files, ${mb(textureRaw)} raw, ${mb(textureBytes)} packed -> ` +
    (includeTextures ? "included" : `omitted (over ${mb(TEXTURE_BUDGET)})`),
);
if (missingNames.size) {
  const top = [...missingNames].sort((a, b) => b[1] - a[1]).slice(0, 10);
  console.log(`most-missed textures: ${top.map(([n, c]) => `${n} (${c})`).join(", ")}`);
}
console.log(
  `pack: ${mb(raw.length)} raw, ${mb(packed.length)} gzipped -> ${relative(process.cwd(), OUT)}`,
);
if (!existsSync(OUT)) throw new Error("pack was not written");
for (const dir of cloned) rmSync(dir, { recursive: true, force: true });
