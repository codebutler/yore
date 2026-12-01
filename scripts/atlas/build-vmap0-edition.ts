// Fetch the four archives listed at https://gis-lab.info/qa/vmap0-eng.html
// into one directory. Run with bun scripts/atlas/build-vmap0-edition.ts DIR OUT.iso
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { atIndex } from "../../apps/atlas/must.ts";
import { BuiltUpPlaces } from "./vmap0/places.ts";
import { inRings } from "../../apps/atlas/itinerary.ts";
import { z } from "zod";
import { readShp } from "./shp/shp.ts";
import { readDbf } from "./shp/dbf.ts";
import { connectivity } from "./nhpn/measure.ts";
import { writeIsoReplacing } from "./tiger/iso-out.mjs";

const pins = {
  eur: "c0ca62fd568a34ab28d6d2bb45589deec6886537e046d5f25a2eb049a8b0d24f",
  noa: "1493aeaddc57ad9c1685e40cfbabf3b71ef2eb399ed041880602ff4f9eb71b61",
  sas: "247440cbdb1b6f7619444e0f03c997c8d9fea7cbe97788417554c3f02b432b4d",
  soa: "17b8c37e732b08b9b467c4ea9bf3ce6d64affc2366283cb04cc55491cc5d7afe",
};
const [dir, out] = process.argv.slice(2);
if (!dir || !out) throw new Error("Expected archive directory and output ISO path");
const work = mkdtempSync(join(tmpdir(), "atlas-vmap0-"));
const disc = join(work, "disc");
mkdirSync(disc);
const builtUp = new BuiltUpPlaces();
const controls = z
  .object({
    states: z.array(
      z.object({ abbr: z.string(), rings: z.array(z.array(z.tuple([z.number(), z.number()]))) }),
    ),
  })
  .parse(JSON.parse(readFileSync(new URL("../../apps/atlas/us.json", import.meta.url), "utf8")))
  .states.filter((s) => s.abbr === "CT" || s.abbr === "WY");
const measurements: Record<string, ReturnType<typeof connectivity>> = {};
const volumeLabel = "Atlas World 1985";
try {
  const geo = join(work, "transport.jsonl");
  const fd = openSync(geo, "w");
  function feature(
    layer: string,
    type: string,
    coordinates: unknown,
    properties: Record<string, string>,
    minzoom: number,
  ) {
    writeSync(
      fd,
      JSON.stringify({
        type: "Feature",
        tippecanoe: { layer, minzoom },
        properties,
        geometry: { type, coordinates },
      }) + "\n",
    );
  }
  try {
    for (const [zone, pin] of Object.entries(pins)) {
      const archive = join(dir, zone + ".7z");
      if (createHash("sha256").update(readFileSync(archive)).digest("hex") !== pin)
        throw new Error("Wrong archive: " + archive);
      execFileSync("7z", [
        "x",
        "-y",
        "-o" + work,
        archive,
        ...["trans-road-l", "trans-railroad-l", "pop-built-up-a", "pop-built-up-area-p"].flatMap(
          (layer) => ["shp", "dbf", "prj"].map((ext) => zone + "/" + layer + "." + ext),
        ),
      ]);
      const links: { link: { line: [number, number][] } }[] = [];
      for (const layer of [
        "trans-road-l",
        "trans-railroad-l",
        "pop-built-up-a",
        "pop-built-up-area-p",
      ]) {
        const path = join(work, zone, layer);
        if (!existsSync(path + ".shp") && layer === "pop-built-up-area-p") continue;
        if (!readFileSync(path + ".prj", "utf8").includes('DATUM["D_WGS_1984"'))
          throw new Error(path + " datum");
        const shp = readFileSync(path + ".shp");
        const point = layer.endsWith("-p");
        const records = point
          ? []
          : readShp(shp, { accept: layer.endsWith("-a") ? [5] : [3], what: path }).records;
        const dbf = readDbf(readFileSync(path + ".dbf"), { what: path, encoding: "latin1" });
        if (!point && records.length !== dbf.count) throw new Error(path + " row count");
        let at = 100;
        for (let i = 0; i < dbf.count; i++) {
          const row = dbf.row(i);
          const parts = records[i]?.parts ?? [];
          if (layer.startsWith("pop")) {
            const name = row.NAM;
            if (!point && (typeof name !== "string" || !name || name === "UNK" || name === "N/A"))
              continue;
            let bounds: [number, number, number, number];
            if (point) {
              const len = shp.readInt32BE(at + 4) * 2;
              at += 8;
              const pos = at;
              at += len;
              if (shp.readInt32LE(pos) === 0) continue;
              if (shp.readInt32LE(pos) !== 1 || len !== 20)
                throw new Error(path + " invalid point");
              const x = shp.readDoubleLE(pos + 4),
                y = shp.readDoubleLE(pos + 12);
              bounds = [x, y, x, y];
            } else {
              let w = 180,
                s = 90,
                e = -180,
                n = -90;
              for (const part of parts)
                for (let j = 0; j < part.length; j += 2) {
                  const x = atIndex(part, j),
                    y = atIndex(part, j + 1);
                  w = Math.min(w, x);
                  e = Math.max(e, x);
                  s = Math.min(s, y);
                  n = Math.max(n, y);
                }
              if (e < w) continue;
              bounds = [w, s, e, n];
            }
            if (typeof name === "string" && name && name !== "UNK" && name !== "N/A")
              builtUp.add(name, bounds);
          } else {
            for (const part of parts) {
              const line: [number, number][] = [];
              for (let j = 0; j < part.length; j += 2)
                line.push([atIndex(part, j), atIndex(part, j + 1)]);
              if (line.length < 2) continue;
              if (layer === "trans-railroad-l") feature("rail", "LineString", line, {}, 5);
              else {
                const cls = (
                  { "Primary Route": "P", "Secondary Route": "S", Unknown: "O" } as Record<
                    string,
                    string
                  >
                )[String(row.RTT_DESCRI)];
                if (!cls) throw new Error(path + " route type " + String(row.RTT_DESCRI));
                feature(
                  "roads",
                  "LineString",
                  line,
                  { cls },
                  cls === "P" ? 4 : cls === "S" ? 6 : 8,
                );
                links.push({ link: { line } });
              }
            }
          }
        }
      }
      measurements[zone] = connectivity(links);
      console.log(zone, measurements[zone]);
      if (zone === "noa")
        for (const state of controls) {
          const inside = links.filter(({ link }) => {
            const [lon, lat] = atIndex(link.line, Math.floor(link.line.length / 2));
            return inRings(state.rings, lon, lat);
          });
          measurements[state.abbr] = connectivity(inside);
          console.log(state.abbr, measurements[state.abbr]);
        }
    }
    const places = builtUp.labels();
    writeFileSync(join(disc, "cities.json.gz"), gzipSync(JSON.stringify(places)));
    for (const place of places) {
      // The source has no population. Use footprint size for label priority.
      const zoom = place.weight > 0.12 ? 1 : place.weight > 0.02 ? 4 : place.weight > 0.003 ? 6 : 8;
      feature(
        "places",
        "Point",
        [place.lon, place.lat],
        { name: place.name, weight: String(place.weight) },
        zoom,
      );
    }
  } finally {
    closeSync(fd);
  }

  execFileSync(
    "tippecanoe",
    [
      "-q",
      "--drop-rate=1",
      "-Z0",
      "-z8",
      "--no-feature-limit",
      "--no-tile-size-limit",
      "--coalesce",
      "-o",
      "disc/transport.pmtiles",
      "transport.jsonl",
    ],
    { stdio: "inherit", cwd: work, env: { ...process.env, TIPPECANOE_MAX_THREADS: "4" } },
  );
  writeFileSync(
    join(disc, "meta.json"),
    JSON.stringify({
      format: "transport",
      volumeLabel,
      bbox: [-180, -90, 180, 90],
      sources: pins,
      connectivity: measurements,
    }),
  );
  writeIsoReplacing({ volumeLabel, dir: disc, out });
  const image = readFileSync(out);
  writeFileSync(
    out + ".json",
    JSON.stringify(
      {
        bytes: image.length,
        sha256: createHash("sha256").update(image).digest("hex"),
        sources: pins,
        connectivity: measurements,
      },
      null,
      2,
    ) + "\n",
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
