// Build a SELF-CONTAINED HTML report (base64-inlined images) from an
// existing before/after shot run, so it can be shared/opened anywhere
// without the shots/ tree. Focuses on meaningful diffs.
//
//   bun inline-report.mjs [shotsDir=./shots] [minPct=0.2] [outFile=./shots/report-inline.html]
//
// Includes every window whose dimensions changed or whose changed-pixel
// percentage is >= minPct. Sorted by severity.

import { readdir, readFile, writeFile } from "node:fs/promises";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";

const SHOTS = process.argv[2] || "./shots";
const MIN = parseFloat(process.argv[3] || "0.2") / 100;
const OUT = process.argv[4] || `${SHOTS}/report-inline.html`;

const list = async (d) =>
  (await readdir(`${SHOTS}/${String(d)}`).catch(() => [])).filter((f) => f.endsWith(".png"));
const before = new Set(await list("before"));
const after = new Set(await list("after"));
const b64 = async (d, f) =>
  `data:image/png;base64,${(await readFile(`${SHOTS}/${String(d)}/${String(f)}`)).toString("base64")}`;

const rows = [];
for (const f of new Set([...before, ...after])) {
  if (!before.has(f) || !after.has(f)) {
    rows.push({ f, status: !before.has(f) ? "added" : "removed", score: 1 });
    continue;
  }
  const a = PNG.sync.read(await readFile(`${SHOTS}/before/${f}`));
  const c = PNG.sync.read(await readFile(`${SHOTS}/after/${f}`));
  if (a.width !== c.width || a.height !== c.height) {
    rows.push({
      f,
      status: "size",
      score: Infinity,
      detail: `${String(a.width)}×${String(a.height)} → ${String(c.width)}×${String(c.height)}`,
    });
    continue;
  }
  const diff = new PNG({ width: a.width, height: a.height });
  const changed = pixelmatch(a.data, c.data, diff.data, a.width, a.height, {
    threshold: 0.1,
    includeAA: false,
  });
  const pct = changed / (a.width * a.height);
  if (pct >= MIN)
    rows.push({
      f,
      status: "diff",
      score: pct,
      detail: `${(pct * 100).toFixed(2)}%`,
      diffPng: PNG.sync.write(diff),
    });
}

const rank = { size: 3, diff: 2, added: 1, removed: 1 };
rows.sort((x, y) => rank[y.status] - rank[x.status] || y.score - x.score);

const esc = (s) =>
  String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const imgs = [];
for (const r of rows) {
  const cells = [];
  if (before.has(r.f))
    cells.push(
      `<figure><figcaption>before</figcaption><img src="${await b64("before", r.f)}"></figure>`,
    );
  if (after.has(r.f))
    cells.push(
      `<figure><figcaption>after</figcaption><img src="${await b64("after", r.f)}"></figure>`,
    );
  if (r.diffPng)
    cells.push(
      `<figure><figcaption>diff</figcaption><img src="data:image/png;base64,${Buffer.from(r.diffPng).toString("base64")}"></figure>`,
    );
  imgs.push(
    `<section class="${r.status}"><h2>${esc(r.f)} <small>${r.status}${r.detail ? " · " + esc(r.detail) : ""}</small></h2><div class=row>${cells.join("")}</div></section>`,
  );
}

const html = `<!doctype html><meta charset=utf8><title>visual regression — isolation</title>
<style>
 body{font:13px system-ui,sans-serif;margin:18px;background:#15171c;color:#e6e6e6}
 h1{font-size:17px} .sub{color:#9aa;margin:4px 0 18px}
 section{border:1px solid #2c313a;border-radius:6px;padding:10px 12px;margin:0 0 14px;background:#1b1e24}
 section.size{border-color:#e5533d} h2{font-size:14px;margin:0 0 8px} h2 small{color:#fb3;font-weight:400}
 section.size h2 small{color:#e5533d}
 .row{display:flex;gap:14px;flex-wrap:wrap;align-items:flex-start}
 figure{margin:0} figcaption{color:#8aa;font-size:11px;margin-bottom:3px}
 img{max-width:380px;background:#fff;border:1px solid #333;image-rendering:pixelated;display:block}
</style>
<h1>Visual regression — shadow-DOM isolation (${String(rows.length)} windows shown, ≥${String(MIN * 100)}% or size change)</h1>
<div class=sub>before = 26e5fc5 (pre-isolation) · after = 31d1282 (isolation tip). Smaller sub-pixel diffs omitted.</div>
${imgs.join("\n")}`;
await writeFile(OUT, html);
console.log(
  `wrote ${OUT} (${String(rows.length)} windows, ${(Buffer.byteLength(html) / 1e6).toFixed(2)} MB)`,
);
