/** @import * as ZodTypes from "zod" */
// Compare two directories of window screenshots (before/ vs after/) and
// emit per-window diff images + an HTML report sorted by severity.
//
//   bun png-diff.mjs ./shots/before ./shots/after ./shots/diff
//
// For each PNG present in both dirs: equal dimensions → pixelmatch diff
// (count of changed pixels + a red-highlight diff image); different
// dimensions → flagged as DIMENSION CHANGED (a strong regression signal),
// no pixel diff. Files present in only one side are reported as added/removed.
// A scene may set `pixelCompare:false` when its pixels are intentionally
// volatile; its geometry/style remains covered by compare-shell's manifest.

import { readdir, mkdir, readFile, writeFile } from "node:fs/promises";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { shellManifestSchema } from "./shell-manifest.mjs";

const [beforeDir, afterDir, outDir] = process.argv.slice(2);
if (!beforeDir || !afterDir || !outDir) {
  console.error("usage: bun png-diff.mjs <beforeDir> <afterDir> <outDir>");
  process.exit(1);
}
await mkdir(outDir, { recursive: true });

/** @param {string} d */
const pngs = async (d) => (await readdir(d).catch(() => [])).filter((f) => f.endsWith(".png"));
/** @param {string} d */
const excludedByManifest = async (d) => {
  /** @type {ZodTypes.infer<typeof shellManifestSchema>} */
  let manifest;
  try {
    manifest = shellManifestSchema.parse(JSON.parse(await readFile(`${d}/manifest.json`, "utf8")));
  } catch {
    return new Set();
  }
  return new Set(
    Object.entries(manifest.scenes || {})
      .filter(([, scene]) => scene?.pixelCompare === false)
      .flatMap(([name]) => [`${name}.png`, `${name}__desktop.png`]),
  );
};
const before = new Set(await pngs(beforeDir));
const after = new Set(await pngs(afterDir));
const excluded = new Set([
  ...(await excludedByManifest(beforeDir)),
  ...(await excludedByManifest(afterDir)),
]);
const all = [...new Set([...before, ...after])].filter((file) => !excluded.has(file)).sort();

const rows = [];
for (const f of all) {
  if (!before.has(f)) {
    rows.push({ f, status: "added", score: 0 });
    continue;
  }
  if (!after.has(f)) {
    rows.push({ f, status: "removed", score: 0 });
    continue;
  }

  const a = PNG.sync.read(await readFile(`${beforeDir}/${f}`));
  const b = PNG.sync.read(await readFile(`${afterDir}/${f}`));
  if (a.width !== b.width || a.height !== b.height) {
    rows.push({
      f,
      status: "size",
      score: Infinity,
      detail: `${String(a.width)}×${String(a.height)} → ${String(b.width)}×${String(b.height)}`,
    });
    continue;
  }
  const diff = new PNG({ width: a.width, height: a.height });
  const changed = pixelmatch(a.data, b.data, diff.data, a.width, a.height, {
    threshold: 0.1,
    includeAA: false,
  });
  const pct = changed / (a.width * a.height);
  if (changed > 0) await writeFile(`${outDir}/${f}`, PNG.sync.write(diff));
  rows.push({
    f,
    status: changed ? "diff" : "same",
    score: pct,
    detail: `${String(changed)}px (${(pct * 100).toFixed(2)}%)`,
  });
}

// Sort: size changes first, then by descending diff %, then unchanged.
const rank = { size: 3, diff: 2, added: 1, removed: 1, same: 0 };
rows.sort((x, y) => rank[y.status] - rank[x.status] || y.score - x.score);

const changedRows = rows.filter((r) => r.status !== "same");
const esc = (s) =>
  String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const cell = (dir, f, has) =>
  has ? `<img loading="lazy" src="../${String(dir)}/${esc(f)}">` : "<span class=none>—</span>";
const html = `<!doctype html><meta charset=utf8><title>visual regression</title>
<style>
 body{font:13px system-ui,sans-serif;margin:16px;background:#111;color:#ddd}
 h1{font-size:16px} .sub{color:#999;margin-bottom:14px}
 table{border-collapse:collapse;width:100%} td,th{border:1px solid #333;padding:6px;vertical-align:top;text-align:left}
 img{max-width:340px;display:block;background:#fff;image-rendering:pixelated}
 .none{color:#555} tr.size{outline:2px solid #e55} tr.diff td:first-child{color:#fb3} tr.added td:first-child{color:#5b5} tr.removed td:first-child{color:#e55}
 code{color:#9cf}
</style>
<h1>Visual regression — ${String(changedRows.length)} changed / ${String(rows.length)} windows</h1>
<div class=sub>before: <code>${esc(beforeDir)}</code> &nbsp; after: <code>${esc(afterDir)}</code></div>
<table><tr><th>window</th><th>status</th><th>before</th><th>after</th><th>diff</th></tr>
${rows
  .map(
    (
      r,
    ) => `<tr class="${r.status}"><td><b>${esc(r.f)}</b></td><td>${r.status}${r.detail ? `<br><small>${esc(r.detail)}</small>` : ""}</td>
<td>${cell("before", r.f, before.has(r.f))}</td><td>${cell("after", r.f, after.has(r.f))}</td>
<td>${r.status === "diff" ? cell("diff", r.f, true) : ""}</td></tr>`,
  )
  .join("\n")}
</table>`;
await writeFile(`${outDir}/report.html`, html);

// Console summary
console.log(
  `\n=== Visual regression: ${String(changedRows.length)} changed of ${String(rows.length)} windows ===`,
);
for (const r of changedRows) {
  console.log(`  ${r.status.toUpperCase().padEnd(7)} ${r.f}${r.detail ? "  " + r.detail : ""}`);
}
if (excluded.size) {
  console.log(
    `  SKIPPED ${String(excluded.size)} volatile capture(s) marked pixelCompare:false in manifest`,
  );
}
console.log(`\nReport: ${outDir}/report.html`);
