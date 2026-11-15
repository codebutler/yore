// Paced, resumable downloader for the Omnia Images plates — the correct tool for
// a RATE-limited endpoint. upload.wikimedia.org throttles by requests-per-second
// (not by IP block): spaced-out single requests return 200, a burst returns 429.
// aria2 can't cap requests/sec, so this does: ONE request at a time, ~PACE ms
// apart, with Chrome-mimic headers, honoring Retry-After on the rare miss.
//
//   bun scripts/omnia/fetch-images-paced.mjs [--pace 700] [--list data/omnia-images/urls.txt]
//
// Reads the aria2-format URL list (url line + "  dir=" + "  out="), skips files
// already on disk (resumable), writes real 404s to notfound.txt and any URLs
// still throttled after retries to throttled.txt.

import { existsSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";

/** @param {string} flag @param {string} dflt */
function arg(flag, dflt) {
  const i = process.argv.indexOf(flag);
  const value = i !== -1 ? process.argv[i + 1] : undefined;
  return value || dflt;
}
const PACE = Number(arg("--pace", "700")); // ms between request starts
const LIST = arg("--list", "data/omnia-images/urls.txt");
const OUT_DIR = "data/omnia-images";

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "sec-ch-ua": '"Chromium";v="126", "Not.A/Brand";v="24"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Linux"',
  "Sec-Fetch-Dest": "image",
  "Sec-Fetch-Mode": "no-cors",
  "Sec-Fetch-Site": "cross-site",
  Referer: "https://en.wikipedia.org/",
};

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Parse the aria2 input file into { url, path } entries.
/** @type {{url:string,path:string}[]} */
const entries = [];
{
  const lines = readFileSync(LIST, "utf8").split("\n");
  /** @type {string | null} */
  let url = null;
  /** @type {string | null} */
  let dir = null;
  /** @type {string | null} */
  let out = null;
  const flush = () => {
    if (url && dir && out) entries.push({ url, path: `${dir}/${out}` });
    url = dir = out = null;
  };
  for (const line of lines) {
    if (/^https?:\/\//.test(line)) {
      flush();
      url = line.trim();
    } else if (line.startsWith("  dir=")) dir = line.slice(6).trim();
    else if (line.startsWith("  out=")) out = line.slice(6).trim();
  }
  flush();
}

const counts = { ok: 0, skip: 0, notfound: 0, throttled: 0, error: 0 };
/** @type {string[]} */
const notfound = [];
/** @type {{url:string,path:string}[]} */
const throttled = [];

// Fetch one file. Returns "ok" | "skip" | "notfound" | "throttled" | "error".
/** @param {string} url @param {string} path */
async function fetchOne(url, path) {
  if (existsSync(path) && statSync(path).size > 0) return "skip";
  mkdirSync(dirname(path), { recursive: true });
  let wait = 3000;
  for (let attempt = 0; attempt < 4; attempt++) {
    let res;
    try {
      res = await fetch(url, { headers: HEADERS });
    } catch {
      if (attempt === 3) return "error";
      await sleep(wait);
      wait = Math.min(wait * 2, 20000);
      continue;
    }
    if (res.status === 429 || res.status === 503) {
      // Rare when paced. Honor Retry-After but cap it — if it's a long (600s)
      // penalty, defer this file to a later pass rather than stalling here.
      const ra = Number(res.headers.get("retry-after"));
      if (Number.isFinite(ra) && ra > 15) return "throttled"; // defer, don't wait minutes
      if (attempt === 3) return "throttled";
      await sleep(Number.isFinite(ra) && ra > 0 ? ra * 1000 : wait);
      wait = Math.min(wait * 2, 20000);
      continue;
    }
    if (res.status === 404) return "notfound";
    if (!res.ok) {
      if (attempt === 3) return "error";
      await sleep(wait);
      wait = Math.min(wait * 2, 20000);
      continue;
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    writeFileSync(path, buf);
    return "ok";
  }
  return "error";
}

/** @param {{url:string,path:string}[]} items @param {string} label */
async function pass(items, label) {
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item) throw new Error("Missing download item");
    const { url, path } = item;
    const started = Date.now();
    const r = await fetchOne(url, path);
    counts[r]++;
    if (r === "notfound") notfound.push(url);
    if (r === "throttled") throttled.push({ url, path });
    if ((i + 1) % 25 === 0 || i === items.length - 1) {
      process.stdout.write(
        `\r[${label}] ${String(i + 1)}/${String(items.length)}  ok=${String(counts.ok)} skip=${String(counts.skip)} 404=${String(counts.notfound)} throttled=${String(counts.throttled)} err=${String(counts.error)}   `,
      );
    }
    if (r !== "skip") {
      const elapsed = Date.now() - started;
      if (elapsed < PACE) await sleep(PACE - elapsed); // pace only real requests
    }
  }
  process.stdout.write("\n");
}

mkdirSync(OUT_DIR, { recursive: true });
console.log(
  `${String(entries.length)} files in list · pacing ${String(PACE)}ms/request · Chrome-mimic headers`,
);
await pass(entries, "main");

// One retry pass for anything deferred as throttled (throttle usually eased by now).
if (throttled.length) {
  console.log(`\nretrying ${String(throttled.length)} throttled files …`);
  const retry = throttled.splice(0);
  await pass(retry, "retry");
}

if (notfound.length) writeFileSync(`${OUT_DIR}/notfound.txt`, notfound.join("\n") + "\n");
if (throttled.length)
  writeFileSync(`${OUT_DIR}/throttled.txt`, throttled.map((t) => t.url).join("\n") + "\n");

console.log(
  `\nDONE — ok=${String(counts.ok)} skipped=${String(counts.skip)} notfound(404)=${String(counts.notfound)} ` +
    `stillThrottled=${String(throttled.length)} errors=${String(counts.error)}`,
);
if (notfound.length)
  console.log(
    `  ${String(notfound.length)} genuine 404s → ${OUT_DIR}/notfound.txt (these need imageinfo resolve)`,
  );
if (throttled.length)
  console.log(
    `  ${String(throttled.length)} still throttled → ${OUT_DIR}/throttled.txt (re-run to resume)`,
  );
