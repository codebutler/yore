#!/usr/bin/env bun

// Compare the parity captures in DIR (web-dom/, web-skia/, native-skia/ —
// any two or more) window by window, and write DIR/report.html +
// DIR/results.json ranked by the worst difference.
//
//   bun scripts/visual/parity/compare.mjs --dir DIR [--threshold 0.1]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { compareImages, readPng, writePng } from "./images.mjs";

const RENDERERS = [
  { id: "web-dom", label: "DOM" },
  { id: "web-skia", label: "Skia (web)" },
  { id: "native-skia", label: "Skia (native)" },
];
// A frame this many logical px off is a layout difference, not rounding.
const SIZE_TOLERANCE = 2;

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) args[argv[i]?.replace(/^--/, "")] = argv[i + 1];
  if (!args.dir) throw new Error("Usage: compare.mjs --dir DIR [--threshold 0.1]");
  return { dir: resolve(args.dir), threshold: Number(args.threshold ?? 0.1) };
}

// The page's own error, from a capture that kept agent-browser's envelope.
function firstLine(error = "") {
  const wrapped = /^agent-browser \S+ failed: (\{.*)$/s.exec(error);
  if (wrapped)
    try {
      const page = JSON.parse(wrapped[1]).error;
      if (typeof page === "string") error = page.replace(/^Evaluation error: /, "");
    } catch {}
  return error.split("\n")[0];
}

const { dir, threshold } = parseArgs(process.argv.slice(2));
const present = RENDERERS.filter((r) => existsSync(join(dir, r.id, "manifest.json"))).map((r) => ({
  ...r,
  manifest: JSON.parse(readFileSync(join(dir, r.id, "manifest.json"), "utf8")),
}));
if (present.length < 2)
  throw new Error(
    `need at least two captures in ${dir} (found ${present.map((r) => r.id).join(", ") || "none"})`,
  );
const scales = new Set(present.map((r) => r.manifest.scale));
if (scales.size > 1)
  throw new Error(
    `captures were taken at different scales (${present.map((r) => `${r.id}=${r.manifest.scale}`).join(", ")}); re-capture at one scale rather than diffing resampled pixels`,
  );
const scale = [...scales][0] ?? 1;

const pairs = [];
for (let i = 0; i < present.length; i++)
  for (let j = i + 1; j < present.length; j++) pairs.push([present[i], present[j]]);

const sceneNames = [...new Set(present.flatMap((r) => Object.keys(r.manifest.scenes)))].sort();
const rows = [];
const problems = [];
for (const name of sceneNames) {
  const byRenderer = Object.fromEntries(present.map((r) => [r.id, r.manifest.scenes[name]]));
  for (const r of present) {
    const scene = byRenderer[r.id];
    if (!scene)
      problems.push({
        scene: name,
        renderer: r.id,
        status: "missing",
        detail: "scene not captured",
      });
    else if (scene.status !== "ok")
      problems.push({
        scene: name,
        renderer: r.id,
        status: scene.status,
        detail: scene.refusal
          ? `${scene.refusal.widget ?? "?"} widget${scene.refusal.required ? ` (needs ${scene.refusal.required})` : ""}`
          : firstLine(scene.error),
      });
    else if (scene.pageErrors?.length)
      problems.push({
        scene: name,
        renderer: r.id,
        status: "page errors",
        detail: scene.pageErrors[0].split("\n")[0],
      });
  }
  const okScenes = present.filter((r) => byRenderer[r.id]?.status === "ok");
  if (okScenes.length < 2) continue;
  const mode = byRenderer[okScenes[0].id].mode;
  // Desktop scenes compare the whole desktop; window scenes each window.
  const keys =
    mode === "desktop"
      ? [{ key: `${name}__desktop`, file: (r) => byRenderer[r.id].desktop, info: () => null }]
      : [...new Set(okScenes.flatMap((r) => byRenderer[r.id].windows.map((w) => w.key)))].map(
          (key) => ({
            key,
            file: (r) => byRenderer[r.id].windows.find((w) => w.key === key)?.file,
            info: (r) => byRenderer[r.id].windows.find((w) => w.key === key) ?? null,
          }),
        );
  for (const target of keys) {
    const row = {
      scene: name,
      key: target.key,
      mode,
      volatile: Boolean(byRenderer[okScenes[0].id].volatile),
      images: {},
      frames: {},
      flags: new Set(),
      pairs: {},
    };
    for (const r of okScenes) {
      const file = target.file(r);
      if (!file) {
        row.flags.add(`missing in ${r.label}`);
        continue;
      }
      row.images[r.id] = `${r.id}/${file}`;
      const info = target.info(r);
      if (info) {
        row.frames[r.id] = info.frame;
        if (info.occluded) row.flags.add("overlapped");
        if (info.suspect) row.flags.add(`blank in ${r.label}`);
      }
    }
    for (const [a, b] of pairs) {
      if (!row.images[a.id] || !row.images[b.id]) continue;
      const result = compareImages(
        readPng(readFileSync(join(dir, row.images[a.id]))),
        readPng(readFileSync(join(dir, row.images[b.id]))),
        { threshold },
      );
      const pairId = `${a.id}__${b.id}`;
      mkdirSync(join(dir, "diff", pairId), { recursive: true });
      const diffFile = `diff/${pairId}/${target.key}.png`;
      writeFileSync(join(dir, diffFile), writePng(result.diff));
      const sizeOff = Math.max(Math.abs(result.dw), Math.abs(result.dh)) / scale > SIZE_TOLERANCE;
      if (sizeOff) row.flags.add(`size ${a.label}≠${b.label}`);
      row.pairs[pairId] = {
        percent: result.percent,
        diffPixels: result.diffPixels,
        dw: result.dw / scale,
        dh: result.dh / scale,
        sizeOff,
        diff: diffFile,
      };
    }
    row.worst = Math.max(0, ...Object.values(row.pairs).map((p) => p.percent));
    row.flags = [...row.flags];
    rows.push(row);
  }
}

// Size changes first (layout), then the worst pixel share; volatile last.
rows.sort(
  (a, b) =>
    Number(a.volatile) - Number(b.volatile) ||
    Number(Object.values(b.pairs).some((p) => p.sizeOff)) -
      Number(Object.values(a.pairs).some((p) => p.sizeOff)) ||
    b.worst - a.worst,
);

writeFileSync(
  join(dir, "results.json"),
  JSON.stringify(
    {
      renderers: present.map((r) => ({
        id: r.id,
        backend: r.manifest.backend,
        scale: r.manifest.scale,
      })),
      threshold,
      rows,
      problems,
    },
    null,
    2,
  ) + "\n",
);

const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );
const pct = (p) =>
  p
    ? `${p.percent.toFixed(2)}%${p.sizeOff ? ` <b>Δ${p.dw},${p.dh}</b>` : p.dw || p.dh ? ` <small>Δ${p.dw},${p.dh}</small>` : ""}`
    : "—";
const heat = (p) =>
  !p ? "" : p.sizeOff || p.percent >= 5 ? "bad" : p.percent >= 1 ? "warn" : "ok";
const pairLabel = ([a, b]) => `${a.label} ↔ ${b.label}`;
const pairKey = ([a, b]) => `${a.id}__${b.id}`;

const summary = rows
  .map(
    (row, i) =>
      `<tr class="${row.volatile ? "volatile" : ""}"><td><a href="#r${i}">${esc(row.key)}</a></td>${pairs
        .map(
          (pair) =>
            `<td class="${heat(row.pairs[pairKey(pair)])}">${pct(row.pairs[pairKey(pair)])}</td>`,
        )
        .join(
          "",
        )}<td>${esc([...(row.volatile ? ["volatile"] : []), ...row.flags].join(", "))}</td></tr>`,
  )
  .join("\n");

const details = rows
  .map(
    (
      row,
      i,
    ) => `<section id="r${i}"><h3>${esc(row.key)} ${row.volatile ? "<small>(volatile)</small>" : ""} ${row.flags.length ? `<small>${esc(row.flags.join(", "))}</small>` : ""}</h3>
<div class="strip">${present
      .map(
        (r) =>
          `<figure><figcaption>${esc(r.label)}${row.frames[r.id] ? ` <small>${row.frames[r.id].width}×${row.frames[r.id].height}</small>` : ""}</figcaption>${row.images[r.id] ? `<img loading="lazy" src="${esc(row.images[r.id])}">` : "<i>missing</i>"}</figure>`,
      )
      .join("")}${pairs
      .filter((pair) => row.pairs[pairKey(pair)])
      .map(
        (pair) =>
          `<figure><figcaption>${esc(pairLabel(pair))} ${pct(row.pairs[pairKey(pair)])}</figcaption><img loading="lazy" src="${esc(row.pairs[pairKey(pair)].diff)}"></figure>`,
      )
      .join("")}</div></section>`,
  )
  .join("\n");

const problemRows = problems
  .map(
    (p) =>
      `<tr><td>${esc(p.scene)}</td><td>${esc(p.renderer)}</td><td>${esc(p.status)}</td><td>${esc(p.detail)}</td></tr>`,
  )
  .join("\n");

writeFileSync(
  join(dir, "report.html"),
  `<!doctype html><meta charset="utf-8"><title>Renderer parity</title>
<style>
body{font:13px system-ui,sans-serif;margin:16px;background:#fafafa}
table{border-collapse:collapse;margin-bottom:24px}td,th{border:1px solid #ddd;padding:3px 8px;text-align:left}
td.ok{background:#e8f6e8}td.warn{background:#fff3cd}td.bad{background:#f8d7da}tr.volatile{opacity:.55}
.strip{display:flex;gap:12px;overflow-x:auto;align-items:flex-start}
figure{margin:0}figcaption{font-weight:600;margin-bottom:4px}
img{max-width:640px;border:1px solid #ccc;background:repeating-conic-gradient(#eee 0 25%,#fff 0 50%) 0 0/16px 16px}
section{border-top:1px solid #ccc;padding:8px 0}
</style>
<h1>Renderer parity</h1>
<p>${present.map((r) => `${esc(r.label)}: ${esc(r.manifest.backend)}`).join(" · ")} · scale ${scale} · pixelmatch threshold ${threshold}, antialiasing ignored · Δ is the frame size difference in logical px.</p>
<h2>Windows (${rows.length})</h2>
<table><tr><th>window</th>${pairs.map((pair) => `<th>${esc(pairLabel(pair))}</th>`).join("")}<th>notes</th></tr>
${summary}</table>
<h2>Not compared (${problems.length})</h2>
<table><tr><th>scene</th><th>renderer</th><th>status</th><th>detail</th></tr>${problemRows}</table>
<h2>Details</h2>
${details}
`,
);

console.log(
  `${rows.length} windows compared across ${present.map((r) => r.id).join(", ")}; ${problems.length} not compared`,
);
for (const row of rows.slice(0, 15))
  console.log(
    `  ${row.key.padEnd(48)} ${pairs.map((pair) => `${pairLabel(pair)} ${row.pairs[pairKey(pair)] ? row.pairs[pairKey(pair)].percent.toFixed(2) + "%" : "—"}`).join("  ")}${row.flags.length ? `  [${row.flags.join(", ")}]` : ""}`,
  );
console.log(`report: ${join(dir, "report.html")}`);
