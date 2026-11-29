#!/usr/bin/env bun

// Compare the parity captures in DIR (web-dom/, web-skia/, native-skia/ —
// any two or more) window by window, and write DIR/report.html +
// DIR/results.json ranked by the worst difference.
//
//   bun scripts/visual/parity/compare.mjs --dir DIR [--threshold 0.1]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parityManifestSchema } from "./manifest.mjs";
import { required } from "../../../sdk/std/testing/required.ts";
/** @import * as ZodTypes from "zod" */
import { compareImages, readPng, writePng } from "./images.mjs";

const RENDERERS = [
  { id: "web-dom", label: "DOM" },
  { id: "web-skia", label: "Skia (web)" },
  { id: "native-skia", label: "Skia (native)" },
];
// A frame this many logical px off is a layout difference, not rounding.
const SIZE_TOLERANCE = 2;

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {Record<string, string | undefined>} */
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
      const parsed = /** @type {unknown} */ (JSON.parse(wrapped[1]));
      const page =
        parsed !== null && typeof parsed === "object" && "error" in parsed
          ? parsed.error
          : undefined;
      if (typeof page === "string") error = page.replace(/^Evaluation error: /, "");
    } catch {}
  return error.split("\n")[0];
}

const { dir, threshold } = parseArgs(process.argv.slice(2));
const present = RENDERERS.filter((r) => existsSync(join(dir, r.id, "manifest.json"))).map((r) => ({
  ...r,
  manifest: parityManifestSchema.parse(
    JSON.parse(readFileSync(join(dir, r.id, "manifest.json"), "utf8")),
  ),
}));
if (present.length < 2)
  throw new Error(
    `need at least two captures in ${dir} (found ${present.map((r) => r.id).join(", ") || "none"})`,
  );
const scales = new Set(present.map((r) => r.manifest.scale));
if (scales.size > 1)
  throw new Error(
    `captures were taken at different scales (${present.map((r) => `${r.id}=${String(r.manifest.scale)}`).join(", ")}); re-capture at one scale rather than diffing resampled pixels`,
  );
const scale = [...scales][0] ?? 1;

/** @typedef {(typeof present)[number]} Renderer */
/** @typedef {{percent:number,diffPixels:number,dw:number,dh:number,sizeOff:boolean,diff:string}} PairMetrics */
/** @typedef {{scene:string,key:string,mode:string|undefined,volatile:boolean,images:Record<string,string|undefined>,frames:Record<string,{width:number,height:number}|undefined>,flags:string[],pairs:Record<string,PairMetrics|undefined>,worst:number}} ComparisonRow */
/** @type {[Renderer,Renderer][]} */
const pairs = [];
for (let i = 0; i < present.length; i++)
  for (let j = i + 1; j < present.length; j++) pairs.push([present[i], present[j]]);

const sceneNames = [...new Set(present.flatMap((r) => Object.keys(r.manifest.scenes)))].sort();
/** @type {ComparisonRow[]} */
const rows = [];
/** @type {{scene:string,renderer:string,status:string,detail:string}[]} */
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
  /** @param {Renderer} renderer */
  const sceneFor = (renderer) =>
    required(byRenderer[renderer.id], `Missing selected scene ${name} in ${renderer.id}`);
  const mode = sceneFor(okScenes[0]).mode;
  // Desktop scenes compare the whole desktop; window scenes each window.
  const keys =
    mode === "desktop"
      ? [
          {
            key: `${name}__desktop`,
            file: (/** @type {Renderer} */ r) => sceneFor(r).desktop,
            info: () => null,
          },
        ]
      : [...new Set(okScenes.flatMap((r) => sceneFor(r).windows.map((w) => w.key)))].map((key) => ({
          key,
          file: (/** @type {Renderer} */ r) => sceneFor(r).windows.find((w) => w.key === key)?.file,
          info: (/** @type {Renderer} */ r) =>
            sceneFor(r).windows.find((w) => w.key === key) ?? null,
        }));
  for (const target of keys) {
    const flags = new Set();
    /** @type {ComparisonRow} */
    const row = {
      scene: name,
      key: target.key,
      mode,
      volatile: Boolean(sceneFor(okScenes[0]).volatile),
      images: {},
      frames: {},
      flags: [],
      worst: 0,
      pairs: {},
    };
    for (const r of okScenes) {
      const file = target.file(r);
      if (!file) {
        flags.add(`missing in ${r.label}`);
        continue;
      }
      row.images[r.id] = `${r.id}/${file}`;
      const info = target.info(r);
      if (info) {
        row.frames[r.id] = info.frame;
        if (info.occluded) flags.add("overlapped");
        if (info.suspect) flags.add(`blank in ${r.label}`);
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
      if (sizeOff) flags.add(`size ${a.label}≠${b.label}`);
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
    row.flags = [...flags];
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

/** @param {string} s */
const esc = (s) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
/** @param {PairMetrics|undefined} p */
const pct = (p) =>
  p
    ? `${p.percent.toFixed(2)}%${p.sizeOff ? ` <b>Δ${String(p.dw)},${String(p.dh)}</b>` : p.dw || p.dh ? ` <small>Δ${String(p.dw)},${String(p.dh)}</small>` : ""}`
    : "—";
/** @param {PairMetrics|undefined} p */
const heat = (p) =>
  !p ? "" : p.sizeOff || p.percent >= 5 ? "bad" : p.percent >= 1 ? "warn" : "ok";
/** @param {[Renderer,Renderer]} pair */
const pairLabel = ([a, b]) => `${a.label} ↔ ${b.label}`;
/** @param {[Renderer,Renderer]} pair */
const pairKey = ([a, b]) => `${a.id}__${b.id}`;

const summary = rows
  .map(
    (row, i) =>
      `<tr class="${row.volatile ? "volatile" : ""}"><td><a href="#r${String(i)}">${esc(row.key)}</a></td>${pairs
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
    ) => `<section id="r${String(i)}"><h3>${esc(row.key)} ${row.volatile ? "<small>(volatile)</small>" : ""} ${row.flags.length ? `<small>${esc(row.flags.join(", "))}</small>` : ""}</h3>
<div class="strip">${present
      .map(
        (r) =>
          `<figure><figcaption>${esc(r.label)}${row.frames[r.id] ? ` <small>${String(row.frames[r.id].width)}×${String(row.frames[r.id].height)}</small>` : ""}</figcaption>${row.images[r.id] ? `<img loading="lazy" src="${esc(row.images[r.id])}">` : "<i>missing</i>"}</figure>`,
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
<p>${present.map((r) => `${esc(r.label)}: ${esc(r.manifest.backend)}`).join(" · ")} · scale ${String(scale)} · pixelmatch threshold ${String(threshold)}, antialiasing ignored · Δ is the frame size difference in logical px.</p>
<h2>Windows (${String(rows.length)})</h2>
<table><tr><th>window</th>${pairs.map((pair) => `<th>${esc(pairLabel(pair))}</th>`).join("")}<th>notes</th></tr>
${summary}</table>
<h2>Not compared (${String(problems.length)})</h2>
<table><tr><th>scene</th><th>renderer</th><th>status</th><th>detail</th></tr>${problemRows}</table>
<h2>Details</h2>
${details}
`,
);

console.log(
  `${String(rows.length)} windows compared across ${present.map((r) => r.id).join(", ")}; ${String(problems.length)} not compared`,
);
for (const row of rows.slice(0, 15))
  console.log(
    `  ${row.key.padEnd(48)} ${pairs.map((pair) => `${pairLabel(pair)} ${row.pairs[pairKey(pair)] ? row.pairs[pairKey(pair)].percent.toFixed(2) + "%" : "—"}`).join("  ")}${row.flags.length ? `  [${row.flags.join(", ")}]` : ""}`,
  );
console.log(`report: ${join(dir, "report.html")}`);
