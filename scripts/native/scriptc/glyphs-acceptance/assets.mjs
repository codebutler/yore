import { z } from "zod";
// Independent acceptance inventory. The app's forgiving loader may return an
// empty corpus; acceptance must reject that state and missing sidecar assets.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { SETS, ICONS_ROOT } from "../../../../apps/glyphs/store.ts";
import { CORE_FONT_FACES } from "../../../../sdk/platform/font-assets.ts";

export const repository = resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
/** @param {string | Uint8Array} bytes */
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** @param {string} [root] @param {(path:string) => Buffer} [read] */
export function inventoryAssets(root = repository, read = readFileSync) {
  /** @type {Map<string, {path:string,kind:string,bytes:number,sha256:string}>} */
  const files = new Map();
  /** @param {string} path @param {string} kind */
  function asset(path, kind) {
    const full = resolve(root, path);
    if (relative(root, full).split(sep).includes(".."))
      throw new Error(`Asset escapes repository: ${path}`);
    let bytes;
    try {
      bytes = read(full);
    } catch (error) {
      throw new Error(`Missing ${kind} asset: ${path}`, { cause: error });
    }
    if (!bytes.length) throw new Error(`Empty ${kind} asset: ${path}`);
    files.set(path, { path, kind, bytes: bytes.length, sha256: sha256(bytes) });
    return bytes;
  }
  /** @param {string} path @returns {unknown} */
  function json(path) {
    try {
      return JSON.parse(asset(path, "metadata").toString("utf8"));
    } catch (error) {
      throw new Error(`Invalid required metadata: ${path}`, { cause: error });
    }
  }
  const manifest = z.record(z.string(), z.array(z.string())).parse(json("img/icons/manifest.json"));
  const emoji = z.record(z.string(), z.string()).parse(json("img/icons/dotto/emoji-map.json"));
  const attribution = z
    .record(z.string(), z.unknown())
    .parse(json("img/icons/noun-project/attribution.json"));
  const sets = [];
  const pairs = [];
  for (const set of SETS) {
    const names = manifest[set.id];
    if (!Array.isArray(names) || names.length === 0)
      throw new Error(`Missing or empty icon set: ${set.id}`);
    if (new Set(names).size !== names.length) throw new Error(`Duplicate icons: ${set.id}`);
    for (const file of names) {
      if (!/^[^/\\]+\.svg$/.test(file))
        throw new Error(`Invalid icon filename in ${set.id}: ${file}`);
      const path = `${set.root || ICONS_ROOT}${set.dir}/${file}`;
      if (!/<svg[\s>]/.test(asset(path, "svg").toString("utf8")))
        throw new Error(`Invalid SVG asset: ${path}`);
      if (set.id === "noun-project") {
        const credit = z
          .looseObject({ name: z.string().min(1), creator: z.string().min(1) })
          .safeParse(attribution[file]);
        if (!credit.success) throw new Error(`Missing Noun Project attribution: ${file}`);
      }
      pairs.push({ setId: set.id, file, path });
    }
    sets.push({ id: set.id, count: names.length, mono: set.mono });
  }
  const emojiFiles = new Set(Object.values(emoji));
  if (!emojiFiles.size) throw new Error("Emoji mapping is empty");
  // The shipped corpus contains alternate art with no emoji mapping. Report
  // that baseline limitation; the view deliberately falls back to the stem.
  const dotto = manifest.dotto;
  if (!dotto) throw new Error("Missing icon set: dotto");
  const unmappedEmoji = dotto.filter((file) => !emojiFiles.has(file));
  for (const face of Object.values(CORE_FONT_FACES)) {
    for (const path of [face.path, ...("styles" in face ? face.styles : [])]) {
      const bytes = asset(path, "font");
      const signature = bytes.subarray(0, 4).toString("hex");
      if (!["774f4632", "774f4646", "00010000", "4f54544f"].includes(signature))
        throw new Error(`Invalid font asset: ${path}`);
    }
  }
  const records = [...files.values()].sort((a, b) => a.path.localeCompare(b.path, "en"));
  return {
    schema: 1,
    total: pairs.length,
    sets,
    unmappedEmoji,
    sha256: sha256(JSON.stringify(records)),
    files: records,
    pairs,
  };
}
