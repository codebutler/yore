// Regional name files are gzip JSON arrays. The Europe survey expands past
// Chromium's maximum string size. Parse batches of complete rows and keep
// coordinates in numeric pages so only Find's visible hits leave the worker.
import { readStreetNames } from "./dataset-json.ts";
import { atIndex } from "./must.ts";
import { rankedNameRows, type FormerAnswer } from "./search-index.ts";
import { fuzzyMatch } from "../../sdk/std/fuzzy.ts";

const PAGE = 8192;
const STRIDE = 6;

/** Split the outer JSON array at commas outside strings and nested values.
 * Each batch still goes through JSON.parse and the regular row validator. */
async function* batches(file: Blob) {
  const reader = file
    .stream()
    .pipeThrough(new DecompressionStream("gzip"))
    .pipeThrough(new TextDecoderStream("utf-8", { fatal: true }))
    .getReader();
  let pending = "",
    depth = 0,
    quoted = false,
    escaped = false,
    started = false,
    ended = false;
  let hadComma = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      let start = 0,
        cut = -1;
      for (let i = 0; i < value.length; i++) {
        const c = value.charAt(i);
        if (!started || ended) {
          if (!started && c === "[") {
            started = true;
            start = i + 1;
          } else if (c !== "\t" && c !== "\n" && c !== "\r" && c !== " ")
            throw new Error("Invalid street name array");
          continue;
        }
        if (quoted) {
          if (escaped) escaped = false;
          else if (c === "\\") escaped = true;
          else if (c === '"') quoted = false;
        } else if (c === '"') quoted = true;
        else if (c === "{" || c === "[") depth++;
        else if (c === "]" && depth === 0) {
          const tail = pending + value.slice(start, i);
          if (hadComma && !tail.trim()) throw new Error("Trailing street name separator");
          yield readStreetNames(JSON.parse("[" + tail + "]"));
          ended = true;
          pending = "";
          cut = -1;
        } else if (c === "}" || c === "]") depth--;
        else if (c === "," && depth === 0) cut = i;
      }
      if (!started || ended) continue;
      if (cut >= 0) {
        const segment = pending + value.slice(start, cut);
        if (!segment.trim()) throw new Error("Missing street name row");
        yield readStreetNames(JSON.parse("[" + segment + "]"));
        pending = value.slice(cut + 1);
        hadComma = true;
      } else pending += value.slice(start);
    }
    if (!ended) throw new Error("Incomplete street name array");
  } finally {
    reader.releaseLock();
  }
}

export async function openRegionalStreetIndex(file: Blob) {
  const labels: string[] = [],
    lower: string[] = [],
    districts: string[] = [];
  const districtIds = new Map<string, number>();
  const pages: { district: Uint32Array; coords: Float64Array }[] = [];
  for await (const rows of batches(file))
    for (const row of rows) {
      const offset = labels.length % PAGE;
      if (!offset)
        pages.push({ district: new Uint32Array(PAGE), coords: new Float64Array(PAGE * STRIDE) });
      const page = atIndex(pages, pages.length - 1);
      let district = districtIds.get(row.district.toLowerCase());
      if (district === undefined) {
        district = districts.length;
        districts.push(row.district);
        districtIds.set(row.district.toLowerCase(), district);
      }
      page.district[offset] = district;
      page.coords.set([row.lon, row.lat, ...row.extent], offset * STRIDE);
      labels.push(row.name);
      lower.push(row.name.toLowerCase());
    }
  return {
    count: labels.length,
    search(query: string, limit: number): FormerAnswer {
      const comma = query.lastIndexOf(",");
      const district =
        comma < 0
          ? undefined
          : districtIds.get(
              query
                .slice(comma + 1)
                .trim()
                .toLowerCase(),
            );
      const name = district === undefined ? query : query.slice(0, comma).trim();
      const { picked, total } = rankedNameRows(
        lower,
        (i) => atIndex(labels, i),
        name,
        limit,
        district === undefined
          ? undefined
          : (i) => atIndex(pages, Math.floor(i / PAGE)).district[i % PAGE] === district,
      );
      const hits = picked.map((i) => {
        const page = atIndex(pages, Math.floor(i / PAGE)),
          slot = i % PAGE,
          base = slot * STRIDE;
        const district = atIndex(districts, atIndex(page.district, slot));
        const label = atIndex(labels, i);

        return {
          id: "street:" + district + "|" + label,
          label,
          detail: district,
          marks: [...(fuzzyMatch(name, label)?.marks ?? [])],
          lon: atIndex(page.coords, base),
          lat: atIndex(page.coords, base + 1),
          extent: [
            atIndex(page.coords, base + 2),
            atIndex(page.coords, base + 3),
            atIndex(page.coords, base + 4),
            atIndex(page.coords, base + 5),
          ] as [number, number, number, number],
        };
      });
      return { hits, total };
    },
  };
}
