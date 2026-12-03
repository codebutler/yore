// Read a national ISO through the same street, name and vector tile readers as Atlas.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { editionById } from "../../../apps/atlas/catalog.ts";
import { readStreetNames } from "../../../apps/atlas/dataset-json.ts";
import { tigerMeta } from "../../../apps/atlas/editions.ts";
import { tileOfMicro } from "../../../apps/atlas/tiger/format.ts";
import { openStreetStore } from "../../../apps/atlas/tiger/streets.ts";
import { openTiledSource } from "../../../apps/atlas/tiled-source.ts";
import { parseIso } from "../../../sdk/system/files/internal/iso9660.ts";
import { isoMeta, isoReader } from "../tiger/iso-files.ts";

const path = process.argv[2];
assert(path, "Pass a national Mexico ISO");
const image = readFileSync(path);
const file = await isoReader(image);
const rawMeta = isoMeta(file);
const meta = tigerMeta(rawMeta);
assert(meta);
const id = "atlas-mexico-national-" + String(meta.year);
const layers = z
  .object({
    region: z.literal("mexico-national"),
    communeBoundaries: z.literal(true),
    editionRail: z.literal(true).optional(),
    placedAnnotations: z.undefined(),
  })
  .parse(rawMeta);
assert.equal(layers.editionRail === true, meta.year >= 2004);
const edition = editionById(id);
assert(edition && !edition.addresses && !edition.routable);
assert.equal(meta.graph, null);
const sheet = z.object({
  sheet: z.string(),
  edition: z.number().int().max(meta.year),
  upc: z.string().regex(/^\d{12}$/),
  sha256: z.string().regex(/^[\da-f]{64}$/),
  roadParts: z.number().int().nonnegative(),
  streetParts: z.number().int().nonnegative(),
});
const readText = (p: string) => new TextDecoder().decode(file(p));
const sheets = sheet.array().parse(JSON.parse(readText("/sources/sheets.json")));
const { root } = await parseIso(image);
const sources = root.children.find((entry) => entry.name === "sources")?.children;
assert(sources);
const documented = new Set(
  sources
    .filter((entry) => entry.size && /^\d{12}-.+\.(aux|txt|xml)$/i.test(entry.name))
    .map((entry) => entry.name.slice(0, 12)),
);
assert.equal(new Set(sheets.map((s) => s.sheet)).size, sheets.length);
const withRoads = sheets.filter((s) => s.roadParts > 0).length;
const withStreets = sheets.filter((s) => s.streetParts > 0).length;
const byEdition: Record<number, number> = {};
for (const { edition: vintage } of sheets) byEdition[vintage] = (byEdition[vintage] ?? 0) + 1;
const vintageCounts = Object.entries(byEdition).map(([v, count]) => v + " (" + String(count) + ")");
assert.equal(edition.sheetEditions, "Sheet editions by year: " + vintageCounts.join(", ") + ".");
assert(edition.coverage.includes(String(sheets.length) + " available sheets"));
assert(edition.coverage.includes(String(withRoads) + " with roads or tracks"));
assert(edition.coverage.includes(String(withStreets) + " with streets"));
for (const s of sheets) {
  assert(documented.has(s.upc), "Missing original sheet metadata for " + s.upc);
  const receipt = JSON.parse(readText("/sources/" + s.upc + ".json")) as {
    sha256: string;
    product: { key: string; edicion: number; clave_carta: string };
  };
  assert.equal(receipt.sha256, s.sha256);
  assert.equal(receipt.product.key, s.upc);
  assert.equal(receipt.product.edicion, s.edition);
  assert.equal(receipt.product.clave_carta, s.sheet);
  assert(s.streetParts <= s.roadParts);
}
assert(readText("/sources/README.txt").includes("https://www.inegi.org.mx/inegi/terminos.html"));
assert(file("/sources/702825628321-f13d65.aux").length > 0);
const boundary = JSON.parse(readText("/sources/boundary-source.json")) as {
  year: number;
  sha256: string;
  crsSource?: { projectionFile: string; controlVerticesMetres: Record<string, [number, number]> };
};
assert.equal(boundary.year, [1995, 2000, 2005, 2007].filter((y) => y <= meta.year).at(-1));
assert.match(boundary.sha256, /^[a-f0-9]{64}$/);
if (boundary.year === 2005) {
  assert.equal(boundary.crsSource?.projectionFile, "agebs_urb_2005.prj");
  assert.equal(Object.keys(boundary.crsSource.controlVerticesMetres).length, 6);
  assert(readText("/sources/README.txt").includes("municipal polygons lack a PRJ"));
}
if (boundary.year === 2007) {
  assert.equal(
    createHash("sha256").update(file("/sources/Municipios_2007.xml")).digest("hex"),
    "17d8ccf0749f1d218cac7dec61f75f93cf85b8cb1538b37b203263adfc27662d",
  );
  assert.equal(
    createHash("sha256").update(file("/sources/Municipios_2007.prj")).digest("hex"),
    "aaeac58f17e28949308e247e46d708de46e385176598710da6936faec2fd80fd",
  );
  assert(readText("/sources/README.txt").includes("municipal key calculation on 20 December 2010"));
}
async function verifyGuadalajaraOverlay(name: "boundaries" | "rail") {
  const tiles = await openTiledSource(new Blob([file("/" + name + ".pmtiles").slice()]));
  const view = (x: number, y: number): [number, number] => [
    -103.35 + ((x - 256) * 360) / 65536,
    20.67 - ((y - 256) * 360) / 65536,
  ];
  await new Promise<void>((resolve) => {
    tiles.onLoad = () => {
      if ([...tiles.cache.values()].every((entry) => entry.state !== "loading")) resolve();
    };
    tiles.refresh(512, 512, view, 0);
  });
  tiles.refresh(512, 512, view, 0);
  assert(
    tiles[name].some((line) => line.pts.length >= 2),
    "No " + name + " geometry around Guadalajara",
  );
}
await verifyGuadalajaraOverlay("boundaries");
assert(meta.streetNames);
const names = readStreetNames(JSON.parse(gunzipSync(file(meta.streetNames)).toString()));
const guadalajara = names.find((s) => s.name === "AV. VALLARTA" && s.district === "Jalisco");
assert.equal(Boolean(guadalajara), meta.year >= 2004);
if (meta.year < 2004) assert(names.every((s) => /^\d+$/.test(s.name)));
const hit = guadalajara ?? names.find((s) => s.name === "120" && s.district === "E14A14");
assert(hit);
const streets = await openStreetStore(new Blob([file(meta.streets).slice()]), meta.classes);
const index = streets.find(...tileOfMicro(Math.round(hit.lon * 1e6), Math.round(hit.lat * 1e6)));
assert(index >= 0 && (await streets.geometry(index)).coords.length > 0);
const homeTiles = new Set([index]);
for (const chain of streets.visitors(index))
  homeTiles.add(streets.find(...streets.homeTile(chain)));
let onGeometry = false;
for (const tile of homeTiles) {
  const tileNames = await streets.names(tile);
  if (tileNames.primary.some((feature) => feature?.name === hit.name)) {
    onGeometry = true;
    break;
  }
}
assert(onGeometry, "Selected road name missing from the street geometry around its Find result");
if (meta.year >= 2004) {
  await verifyGuadalajaraOverlay("rail");
  const stateFiles = sources.find((entry) => entry.name === "states")?.children;
  assert(stateFiles);
  const products = stateFiles.filter((entry) => /^\d{12}\.json$/.test(entry.name));
  assert.equal(products.length, 32);
  assert(stateFiles.every((entry) => !entry.name.endsWith(".zip")));
  for (const product of products) {
    const upc = product.name.slice(0, 12);
    assert(stateFiles.some((entry) => entry.size && entry.name.startsWith(upc + "-")));
    const receipt = JSON.parse(readText("/sources/states/" + product.name)) as {
      product: { key: string; edicion: number };
      sha256: string;
    };
    assert.equal(receipt.product.key, upc);
    assert.equal(receipt.product.edicion, 2004);
    assert.match(receipt.sha256, /^[a-f0-9]{64}$/);
  }
}
if (meta.year >= 2005) {
  assert.throws(() => file("/annotations.pmtiles"), /not on the disc/);
  assert.throws(() => file("/sources/urban"), /not on the disc/);
  assert(readText("/sources/README.txt").includes("urban census text layer is omitted"));
}
const report = JSON.parse(readFileSync(path + ".json", "utf8")) as {
  bytes: number;
  sha256: string;
  sheetCoverage: unknown;
};
assert.deepEqual(report.sheetCoverage, {
  selected: sheets.length,
  withRoads,
  withStreets,
  byEdition,
});
assert.equal(image.length, report.bytes);
assert.equal(createHash("sha256").update(image).digest("hex"), report.sha256);
console.log(JSON.stringify({ id, ...report, selected: sheets.length, withRoads, withStreets }));
