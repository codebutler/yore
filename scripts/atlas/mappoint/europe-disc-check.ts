// Read the fixture or the full Europe edition through Atlas's own street and
// Find readers. The build report supplies independent chain and place totals.
import { tigerMeta } from "../../../apps/atlas/editions.ts";
import { sha256File } from "../tiger/archive.mjs";
import { isoMeta, isoReader, tigerFilesFromIso } from "../tiger/iso-files.ts";
import { openTigerSource, tigerTowns } from "../../../apps/atlas/tiger/plan.ts";
import { openStreetStore } from "../../../apps/atlas/tiger/streets.ts";
import { buildSearchIndex, search } from "../../../apps/atlas/search-index.ts";

export async function checkEuropeDisc(bytes: Uint8Array) {
  const meta = isoMeta(await isoReader(bytes));
  const files = await tigerFilesFromIso(bytes);
  if (files.graph || !files.streetNames) throw new Error("Expected a named display-only edition");
  const source = await openTigerSource(files);
  const towns = tigerTowns(source.places);
  const index = buildSearchIndex({ streets: source.streets, cities: towns, roads: [], pins: [] });
  const regional = await source.regionalStreets?.();
  const names = regional?.count ?? source.streets?.length;
  const matches = regional?.search("Damrak", 50);
  const hit = search(index, "Damrak", 50, null, null, null, matches).groups[0]?.items[0];
  // The representative vertex moves between surveys. Check the street at
  // Amsterdam Centraal and retain the exact pin for the published 2005 disc.
  if (
    hit?.label !== "Damrak" ||
    hit.lon < 4.8929 ||
    hit.lon > 4.899 ||
    hit.lat < 52.373 ||
    hit.lat > 52.3775 ||
    (tigerMeta(meta)?.year === 2005 &&
      (Math.abs(hit.lon - 4.89507) > 0.0001 || Math.abs(hit.lat - 52.37456) > 0.0001))
  )
    throw new Error("Find missed the Amsterdam Damrak");
  const store = await openStreetStore(files.streets, files.classes);
  let chains = 0;
  for (let tile = 0; tile < store.tiles; tile++) chains += store.entry(tile).chains;
  const home = store.find(Math.floor(hit.lon / 0.05), Math.floor(hit.lat / 0.05));
  const [geometry, tileNames] = await Promise.all([store.geometry(home), store.names(home)]);
  const classes = [
    ...new Set(
      tileNames.primary.flatMap((name, i) =>
        name?.name === "Damrak" ? [files.classes[geometry.classIdx[i] ?? -1]?.[0]] : [],
      ),
    ),
  ].sort((a, b) => (a ?? "").localeCompare(b ?? ""));
  if (
    classes.length !== 2 ||
    !classes.includes("A") ||
    !classes.includes("L") ||
    !towns.some((t) => t.name === "Amsterdam") ||
    !towns.some((t) => t.name === "Utrecht")
  )
    throw new Error("Amsterdam geometry or source localities missing");
  return {
    meta,
    chains,
    places: source.places.localities.length,
    towns: towns.length,
    names,
    nameFileBytes: files.streetNames.size,
    tiles: store.tiles,
    classes,
    hit,
  };
}

if (import.meta.main) {
  const [path, reportPath] = process.argv.slice(2);
  if (!path) throw new Error("Expected an edition ISO and optionally its build report");
  const report = (await Bun.file(reportPath ?? path + ".json").json()) as {
    bytes: number;
    sha256: string;
    chains: number;
    places: number;
  };
  const bytes = Bun.mmap(path, { shared: false });
  if (bytes.length !== report.bytes || sha256File(path) !== report.sha256)
    throw new Error("Image differs from build report");
  const { meta: _meta, ...readback } = await checkEuropeDisc(bytes);
  if (readback.chains !== report.chains || readback.places !== report.places)
    throw new Error("Street or place count differs from source pass");
  console.log(JSON.stringify(readback, null, 2));
}
