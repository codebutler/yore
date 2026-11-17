// Shared build-time helper: download a set of Wikimedia Commons plates into a
// vendored image tree for the optional "Omnia Images" disc (#291 EB1911).
// fetch-eb1911-images.mjs is a thin wrapper over fetchCommonsImages().
//
// Resolves each canonical filename to its real upload.wikimedia.org URL in
// BATCHES via the MediaWiki `imageinfo` API (50 titles/request, redirects +
// normalization followed), then downloads each rendition. This replaced a
// per-file Special:FilePath crawl (~one request per plate) that Wikimedia's
// 2025/26 rate limits throttled — silently dropping ~94% of the EB1911 plates,
// so figures never appeared after installing the disc. Batched imageinfo is
// ~1 API call per 50 plates (well under any limit) AND returns the canonical
// URL, so redirects / extension-case mismatches resolve instead of 404-ing on
// a guessed name.
//
// Browser-free + dependency-light (only node:fs), so it stays importable under
// `bun test`.

import { z } from "zod";
import { mkdirSync, existsSync, writeFileSync, readFileSync, statSync } from "node:fs";

/** @typedef {(url:string, options?:RequestInit)=>Promise<Response>} FetchImage */
export const imageReferences = z.array(z.object({ name: z.string(), file: z.string() }));
const aliasSchema = z.object({ from: z.string(), to: z.string() });
export const imageInfoResponse = z.object({
  error: z.object({ code: z.string().optional() }).optional(),
  query: z
    .object({
      normalized: z.array(aliasSchema).optional(),
      redirects: z.array(aliasSchema).optional(),
      pages: z
        .record(
          z.string(),
          z.object({
            title: z.string(),
            imageinfo: z
              .array(z.object({ url: z.string(), thumburl: z.string().optional() }))
              .optional(),
          }),
        )
        .optional(),
    })
    .optional(),
});
class ThrottledError extends Error {
  /** @type {number | undefined} */
  retryAfterMs;
}

const API = "https://commons.wikimedia.org/w/api.php";
// A descriptive (non-generic) User-Agent — an empty/default one is 403'd by
// Wikimedia. A product token like this is policy-acceptable; contact info is
// requested but not required, and is intentionally omitted here.
export const UA = "pc-omnia-ingest/1.0";

// imageinfo accepts up to 50 titles per query for anonymous clients.
const BATCH = 50;

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Fetch a URL, mapping a throttle (HTTP 429 / 503) to a thrown error annotated
// with `retryAfterMs` parsed from the Retry-After header — so the retry loop
// waits exactly as long as Wikimedia tells us to, instead of guessing.
/** @param {string} url @param {FetchImage} fetchImpl */
async function fetchOrThrottle(url, fetchImpl) {
  const res = await fetchImpl(url, { headers: { "User-Agent": UA } });
  if (res.status === 429 || res.status === 503) {
    const err = new ThrottledError(`HTTP ${String(res.status)} (throttled)`);
    const ra = Number(res.headers.get("retry-after"));
    if (Number.isFinite(ra) && ra > 0) err.retryAfterMs = Math.min(ra * 1000, 120000);
    throw err;
  }
  if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
  return res;
}

// Retry with backoff. Honors an error's `retryAfterMs` (a server Retry-After)
// when present; otherwise exponential 2,4,8,16,30s (capped). `tries` is large
// because upload.wikimedia.org rate-limits a bulk download run hard — we wait
// it out rather than dropping plates.
/** @template T @param {()=>Promise<T>} fn @param {number} tries @returns {Promise<T>} */
async function retrying(fn, tries = 7) {
  if (!Number.isInteger(tries) || tries < 1) throw new RangeError("Retry count must be positive");
  let wait = 2000;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt === tries - 1) throw e;
      const delay =
        typeof e === "object" &&
        e !== null &&
        "retryAfterMs" in e &&
        typeof e.retryAfterMs === "number"
          ? e.retryAfterMs
          : wait;
      await sleep(delay);
      wait = Math.min(wait * 2, 30000);
    }
  }
  throw new Error("Retry loop exhausted without a result");
}

/**
 * Resolve canonical filenames → Map(canonicalFile → renditionUrl) via one
 * imageinfo query. Exported for unit tests (inject `fetchImpl`).
 * @param {string[]} files canonical Commons filenames (no "File:" prefix)
 * @param {number} width iiurlwidth — a downscaled rendition at this width, or
 *   the full-resolution ORIGINAL when width <= 0 (the default). The Omnia Images
 *   disc ships originals — never downscale.
 * @param {FetchImage} [fetchImpl]
 */
export async function resolveBatch(files, width, fetchImpl = fetch) {
  const titles = files.map((f) => `File:${f}`).join("|");
  // width>0 requests a thumbnail (iiurlwidth); width<=0 omits it so imageinfo
  // returns only the original url — no reduced rendition is generated.
  const url =
    `${API}?action=query&format=json&prop=imageinfo&iiprop=url` +
    (width > 0 ? `&iiurlwidth=${String(width)}` : "") +
    `&redirects=1&maxlag=5&titles=${encodeURIComponent(titles)}`;
  const data = await retrying(async () => {
    const res = await fetchOrThrottle(url, fetchImpl);
    const json = imageInfoResponse.parse(await res.json());
    // MediaWiki reports maxlag / ratelimited as an `error` object on an HTTP
    // 200 — NOT a 4xx/5xx. Without this, a throttled batch would parse as zero
    // pages and silently count every plate in it as "missing". Throw so the
    // backoff/retry kicks in instead.
    if (json.error) throw new Error(`API error: ${json.error.code ?? "unknown"}`);
    return json;
  });
  const q = data.query ?? {};
  // Walk normalization → redirect chains back to the requested "File:<file>".
  /** @type {Map<string,string>} */
  const alias = new Map();
  for (const n of q.normalized ?? []) alias.set(n.to, n.from);
  for (const r of q.redirects ?? []) alias.set(r.to, alias.get(r.from) ?? r.from);
  /** @type {Map<string,string>} */
  const urlByFile = new Map();
  for (const page of Object.values(q.pages ?? {})) {
    const requested = alias.get(page.title) ?? page.title; // "File:<file>"
    const file = requested.replace(/^File:/, "");
    const ii = page.imageinfo?.at(0);
    if (ii) urlByFile.set(file, ii.thumburl || ii.url);
    // page.missing → leave unset (counted as "missing")
  }
  return urlByFile;
}

/**
 * Fetch every referenced plate listed in `manifest` ([{ name, file }]) into
 * `outDir`, skipping files already present. Returns a summary object.
 * @param {{ manifest: string, outDir: string, label: string, width?: number, concurrency?: number, fetchImpl?: FetchImage }} opts
 *   width defaults to 0 → full-resolution originals (the disc never downscales).
 */
export async function fetchCommonsImages({
  manifest,
  outDir,
  label,
  width = 0,
  concurrency = 3,
  fetchImpl = fetch,
}) {
  if (!existsSync(manifest)) {
    console.error(`no ${manifest} — run the matching ingest first`);
    process.exit(1);
  }
  mkdirSync(outDir, { recursive: true });

  /** @type {{name: string, file: string}[]} */
  const refs = imageReferences.parse(JSON.parse(readFileSync(manifest, "utf8")));
  /** @param {string} name */
  const have = (name) => existsSync(`${outDir}/${name}`) && statSync(`${outDir}/${name}`).size > 0;
  const pending = refs.filter((r) => !have(r.name));
  const cached = refs.length - pending.length;

  /** @param {string} name @param {string} url */
  async function downloadOne(name, url) {
    const bytes = await retrying(async () => {
      const res = await fetchOrThrottle(url, fetchImpl);
      return new Uint8Array(await res.arrayBuffer());
    });
    writeFileSync(`${outDir}/${name}`, bytes);
    return bytes.length;
  }

  const counts = { ok: 0, missing: 0, error: 0 };
  let totalBytes = 0;
  let done = 0;

  console.log(
    `${label}: ${String(refs.length)} referenced, ${String(cached)} already cached, ` +
      `${String(pending.length)} to fetch (${width > 0 ? `width ${String(width)}` : "originals"}, ~${String(Math.ceil(pending.length / BATCH))} API calls)`,
  );

  for (let b = 0; b < pending.length; b += BATCH) {
    const batch = pending.slice(b, b + BATCH);
    /** @type {Map<string,string>} */
    let urlByFile;
    try {
      urlByFile = await resolveBatch(
        batch.map((r) => r.file),
        width,
        fetchImpl,
      );
    } catch (e) {
      console.error(`\n  ✗ batch resolve failed (${batch.at(0)?.name ?? "empty"}…): ${String(e)}`);
      counts.error += batch.length;
      done += batch.length;
      continue;
    }
    let i = 0;
    async function worker() {
      while (i < batch.length) {
        const ref = batch[i++];
        const url = urlByFile.get(ref.file);
        if (!url) {
          counts.missing++;
        } else {
          try {
            totalBytes += await downloadOne(ref.name, url);
            counts.ok++;
          } catch (e) {
            counts.error++;
            console.error(`\n  ✗ ${ref.name}: ${String(e)}`);
          }
        }
        done++;
        if (done % 100 === 0 || done === pending.length) {
          process.stdout.write(
            `\r${String(counts.ok)} ok, ${String(counts.missing)} missing, ${String(counts.error)} err (${String(done)}/${String(pending.length)}) …`,
          );
        }
      }
    }
    await Promise.all(Array.from({ length: concurrency }, worker));
  }

  const onDisc = cached + counts.ok;
  const summary = {
    referenced: refs.length,
    cached,
    fetched: counts.ok,
    missing: counts.missing,
    errors: counts.error,
    totalBytes,
  };
  writeFileSync(`${outDir}/_manifest.json`, JSON.stringify(summary, null, 2) + "\n");
  const coverage = refs.length ? ((onDisc / refs.length) * 100).toFixed(1) : "0";
  console.log(
    `\ndone: ${String(counts.ok)} fetched, ${String(cached)} cached, ${String(counts.missing)} missing, ${String(counts.error)} errors, ` +
      `${(totalBytes / 1e6).toFixed(1)} MB — coverage ${String(onDisc)}/${String(refs.length)} (${coverage}%)`,
  );
  return summary;
}
