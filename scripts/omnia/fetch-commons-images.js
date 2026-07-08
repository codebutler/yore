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

import { mkdirSync, existsSync, writeFileSync, readFileSync, statSync } from "node:fs";

const API = "https://commons.wikimedia.org/w/api.php";
// A descriptive (non-generic) User-Agent — an empty/default one is 403'd by
// Wikimedia. A product token like this is policy-acceptable; contact info is
// requested but not required, and is intentionally omitted here.
export const UA = "pc-omnia-ingest/1.0";

// imageinfo accepts up to 50 titles per query for anonymous clients.
const BATCH = 50;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Fetch a URL, mapping a throttle (HTTP 429 / 503) to a thrown error annotated
// with `retryAfterMs` parsed from the Retry-After header — so the retry loop
// waits exactly as long as Wikimedia tells us to, instead of guessing.
async function fetchOrThrottle(url, fetchImpl) {
  const res = await fetchImpl(url, { headers: { "User-Agent": UA } });
  if (res.status === 429 || res.status === 503) {
    const err = new Error(`HTTP ${res.status} (throttled)`);
    const ra = Number(res.headers?.get?.("retry-after"));
    if (Number.isFinite(ra) && ra > 0) err.retryAfterMs = Math.min(ra * 1000, 120000);
    throw err;
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

// Retry with backoff. Honors an error's `retryAfterMs` (a server Retry-After)
// when present; otherwise exponential 2,4,8,16,30s (capped). `tries` is large
// because upload.wikimedia.org rate-limits a bulk download run hard — we wait
// it out rather than dropping plates.
async function retrying(fn, tries = 7) {
  let wait = 2000;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt === tries - 1) throw e;
      await sleep(e?.retryAfterMs ?? wait);
      wait = Math.min(wait * 2, 30000);
    }
  }
}

/**
 * Resolve canonical filenames → Map(canonicalFile → renditionUrl) via one
 * imageinfo query. Exported for unit tests (inject `fetchImpl`).
 * @param {string[]} files canonical Commons filenames (no "File:" prefix)
 * @param {number} width iiurlwidth — a downscaled rendition at this width, or
 *   the full-resolution ORIGINAL when width <= 0 (the default). The Omnia Images
 *   disc ships originals — never downscale.
 * @param {typeof fetch} [fetchImpl]
 */
export async function resolveBatch(files, width, fetchImpl = fetch) {
  const titles = files.map((f) => `File:${f}`).join("|");
  // width>0 requests a thumbnail (iiurlwidth); width<=0 omits it so imageinfo
  // returns only the original url — no reduced rendition is generated.
  const url =
    `${API}?action=query&format=json&prop=imageinfo&iiprop=url` +
    (width > 0 ? `&iiurlwidth=${width}` : "") +
    `&redirects=1&maxlag=5&titles=${encodeURIComponent(titles)}`;
  const data = await retrying(async () => {
    const res = await fetchOrThrottle(url, fetchImpl);
    const json = await res.json();
    // MediaWiki reports maxlag / ratelimited as an `error` object on an HTTP
    // 200 — NOT a 4xx/5xx. Without this, a throttled batch would parse as zero
    // pages and silently count every plate in it as "missing". Throw so the
    // backoff/retry kicks in instead.
    if (json?.error) throw new Error(`API error: ${json.error.code ?? "unknown"}`);
    return json;
  });
  const q = data?.query ?? {};
  // Walk normalization → redirect chains back to the requested "File:<file>".
  const alias = new Map();
  for (const n of q.normalized ?? []) alias.set(n.to, n.from);
  for (const r of q.redirects ?? []) alias.set(r.to, alias.get(r.from) ?? r.from);
  const urlByFile = new Map();
  for (const page of Object.values(q.pages ?? {})) {
    const requested = alias.get(page.title) ?? page.title; // "File:<file>"
    const file = requested.replace(/^File:/, "");
    const ii = page.imageinfo?.[0];
    if (ii) urlByFile.set(file, ii.thumburl || ii.url);
    // page.missing → leave unset (counted as "missing")
  }
  return urlByFile;
}

/**
 * Fetch every referenced plate listed in `manifest` ([{ name, file }]) into
 * `outDir`, skipping files already present. Returns a summary object.
 * @param {{ manifest: string, outDir: string, label: string, width?: number, concurrency?: number, fetchImpl?: typeof fetch }} opts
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
  const refs = JSON.parse(readFileSync(manifest, "utf8"));
  const have = (name) => existsSync(`${outDir}/${name}`) && statSync(`${outDir}/${name}`).size > 0;
  const pending = refs.filter((r) => !have(r.name));
  const cached = refs.length - pending.length;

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
    `${label}: ${refs.length} referenced, ${cached} already cached, ` +
      `${pending.length} to fetch (${width > 0 ? `width ${width}` : "originals"}, ~${Math.ceil(pending.length / BATCH)} API calls)`,
  );

  for (let b = 0; b < pending.length; b += BATCH) {
    const batch = pending.slice(b, b + BATCH);
    let urlByFile;
    try {
      urlByFile = await resolveBatch(
        batch.map((r) => r.file),
        width,
        fetchImpl,
      );
    } catch (e) {
      console.error(`\n  ✗ batch resolve failed (${batch[0]?.name}…): ${e}`);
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
            console.error(`\n  ✗ ${ref.name}: ${e}`);
          }
        }
        done++;
        if (done % 100 === 0 || done === pending.length) {
          process.stdout.write(
            `\r${counts.ok} ok, ${counts.missing} missing, ${counts.error} err (${done}/${pending.length}) …`,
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
    `\ndone: ${counts.ok} fetched, ${cached} cached, ${counts.missing} missing, ${counts.error} errors, ` +
      `${(totalBytes / 1e6).toFixed(1)} MB — coverage ${onDisc}/${refs.length} (${coverage}%)`,
  );
  return summary;
}
