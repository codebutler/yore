// scripts/atlas/tiger/archive.mjs
// Getting TIGER county archives onto local disk from one of two sources
// (sources.ts): the Census archive (curl, with retries past its edge cache)
// or a local source mirror (read in place, every file checked against the
// mirror's manifest). Shared by build-tiger-edition.mjs and mirror.mjs.

// Build-time shell-outs (curl / unzip); the rules they follow live in
// sources.ts and retry.ts.
/** @import {StageClock} from "./disc.ts" */
/** @import {Source, SourceManifest, SourceYear} from "./sources.ts" */
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fetchChecked, listCounties, retryUrl } from "./retry.ts";
import {
  ARCHIVES,
  censusUrl,
  checkAgainst,
  manifestCounties,
  manifestEntry,
  manifestKey,
  mirrorKey,
  parseManifest,
} from "./sources.ts";

// Retry the throttle symptoms (timeouts, 5xx, 429, refused).
const CURL = [
  "-fsS",
  "--max-time",
  "120",
  "--retry",
  "12",
  "--retry-delay",
  "4",
  "--retry-connrefused",
];

/** A limit of `n` concurrent calls.
 * @param {number} n */
export function semaphore(n) {
  let active = 0;
  /** @type {(() => void)[]} */
  const waiters = [];
  /** @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>} */
  return async function withSlot(fn) {
    if (active >= n)
      await new Promise((r) => {
        waiters.push(() => {
          r(undefined);
        });
      });
    active++;
    try {
      return await fn();
    } finally {
      active--;
      waiters.shift()?.();
    }
  };
}

/** @param {string} path */
export function sha256File(path) {
  const h = createHash("sha256");
  const fd = openSync(path, "r");
  const buf = new Uint8Array(1 << 22);
  try {
    for (let pos = 0; ; ) {
      const n = readSync(fd, buf, 0, buf.length, pos);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
      pos += n;
    }
  } finally {
    closeSync(fd);
  }
  return h.digest("hex");
}

/** Where child processes' times go (a disc.ts `StageClock`), or null.
 * @type {StageClock | null} */
let clock = null;
/** @param {StageClock | null} c */
export function setStageClock(c) {
  clock = c;
}

/**
 * Bun's resource usage is typed as numbers, but Bun 1.4 returns the child's
 * CPU time as a bigint (microseconds), which cannot be divided by a number.
 * @param {number | bigint} v
 * @returns {number}
 */
function toNumber(v) {
  return typeof v === "bigint" ? Number(v) : v;
}

/**
 * Runs a child process; its wall time, CPU time and peak RSS go to the stage
 * clock under `stage`. Resolves `{ code, stdout }` (latin-1 text), and
 * rejects on a nonzero exit unless `ok` accepts the code.
 * @param {string} stage
 * @param {string} cmd
 * @param {string[]} args
 * @param {{cwd?: string, ok?: (code: number) => boolean}} [opts]
 * @returns {Promise<{code: number, stdout: string}>}
 */
export async function run(stage, cmd, args, { cwd, ok = (code) => code === 0 } = {}) {
  const w = performance.now();
  const p = Bun.spawn([cmd, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).arrayBuffer(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  const u = p.resourceUsage();
  if (clock) {
    clock.add(stage, performance.now() - w, 0, u ? toNumber(u.cpuTime.total) / 1000 : 0);
    const peak = u ? Math.round(toNumber(u.maxRSS) / 1048576) : 0;
    const t = clock.stages[stage];
    if (t) t.childPeakRssMb = Math.max(t.childPeakRssMb ?? 0, peak);
  }
  if (!ok(code))
    throw new Error(
      `${cmd} ${args.join(" ").slice(0, 200)} exited ${String(code)}: ${err.slice(0, 500)}`,
    );
  return { code, stdout: new TextDecoder("latin1").decode(out) };
}

/** The message of a thrown value.
 * @param {unknown} e */
const messageOf = (e) => (e instanceof Error ? e.message : String(e));

/** One zip member as latin-1 text, or undefined when the zip has none (unzip exit 11).
 * @param {string} zip
 * @param {string} name */
export async function member(zip, name) {
  const r = await run("unzip", "unzip", ["-p", "-C", zip, name], {
    ok: (code) => code === 0 || code === 11,
  }).catch((/** @type {unknown} */ e) => {
    throw new Error(`unzip ${zip} ${name}: ${messageOf(e)}`);
  });
  return r.code === 11 || !r.stdout.length ? undefined : r.stdout;
}

/**
 * The archive of one year from one source.
 *   source  { kind: "census" } | { kind: "dir", path }
 *   year    1992 | 2000 | 2006
 *   net     a semaphore for network calls
 *   log     progress lines
 * @param {{source: Source, year: SourceYear, net: ReturnType<typeof semaphore>, log: (line: string) => void}} opts
 */
export function openArchive({ source, year, net, log }) {
  /** @param {string} what */
  const retryLog =
    (what) =>
    /** @param {number} attempt
     * @param {number} wait
     * @param {Error} e */
    (attempt, wait, e) => {
      log(
        `retry: ${what} attempt ${String(attempt)} failed (${e.message.slice(0, 200)}); waiting ${String(wait / 1000)}s`,
      );
    };
  /** @type {SourceManifest | null} */
  let manifest = null;

  /** The mirror's manifest (null from Census). */
  function loadManifest() {
    if (source.kind === "census" || manifest) return manifest;
    manifest = parseManifest(readFileSync(join(source.path, manifestKey(year)), "utf8"), year);
    return manifest;
  }
  /** The mirror's manifest, which a directory source must have. */
  function mirrorManifest() {
    const m = loadManifest();
    if (!m) throw new Error("the source mirror has no manifest");
    return m;
  }

  /** Every county of a state (5-digit FIPS, sorted).
   * @param {string} st
   * @returns {Promise<string[]>} */
  async function counties(st) {
    if (source.kind !== "census") return manifestCounties(mirrorManifest(), st);
    const url = censusUrl(ARCHIVES[year].dir(st));
    return listCounties(
      async (attempt) =>
        (await net(() => run("download", "curl", [...CURL, retryUrl(url, attempt)]))).stdout,
      st,
      `${String(year)} ${st} at ${url}`,
      { onRetry: retryLog(`${String(year)} ${st} listing`) },
    );
  }

  /** @param {string} path
   * @param {string} file
   * @param {number} attempt */
  async function download(path, file, attempt) {
    if (existsSync(file)) return file;
    mkdirSync(dirname(file), { recursive: true });
    await net(() =>
      run("download", "curl", [...CURL, "-o", `${file}.part`, retryUrl(censusUrl(path), attempt)]),
    );
    renameSync(`${file}.part`, file);
    return file;
  }

  /**
   * A local copy (kept at `file`) of archive file `path` that passes
   * `check`. From Census a copy that fails is dropped and fetched again;
   * after the tries the error names the file. From a mirror the file is
   * read in place, and a file missing or different from the manifest fails.
   * @param {string} path
   * @param {string} file
   * @param {(got: string) => Promise<void>} check
   * @returns {Promise<string>}
   */
  async function get(path, file, check) {
    if (source.kind === "dir") {
      const at = join(source.path, mirrorKey(year, path));
      if (!existsSync(at)) throw new Error(`${at} is missing from the source mirror`);
      const entry = manifestEntry(mirrorManifest(), path);
      const verify = () => {
        checkAgainst(entry, statSync(at).size, sha256File(at));
      };
      if (clock) clock.time("mirror read (sha256 verify)", verify);
      else verify();
      await check(at);
      return at;
    }
    return fetchChecked(
      (attempt) => download(path, file, attempt),
      check,
      (got) => {
        rmSync(got, { force: true });
      },
      { tries: 6, onRetry: retryLog(`${String(year)} ${path}`) },
    ).catch((/** @type {unknown} */ e) => {
      throw new Error(`${String(year)} ${path}: unreadable after 6 tries: ${messageOf(e)}`);
    });
  }

  /** Whether `get` returns the source's own file (a directory), which must not be deleted. */
  const inPlace = source.kind === "dir";
  return { counties, get, inPlace, manifest: loadManifest };
}
