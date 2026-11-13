// scripts/atlas/tiger/archive.mjs
// Getting TIGER county archives onto local disk from one of three sources
// (sources.ts): the Census archive (curl, with retries past its edge cache),
// the private mirror (rclone from `pc-sources`, every file checked against
// the mirror's manifest) or a local directory in the mirror's layout (read
// in place, checked the same way). Shared by build-tiger-edition.mjs and
// mirror-upload.mjs.

// @ts-nocheck — build-time shell-outs (curl / rclone / unzip); the typed
// rules live in sources.ts and retry.ts.
import { execFile } from "node:child_process";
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
import { promisify } from "node:util";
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

const execFileP = promisify(execFile);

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

/** A limit of `n` concurrent calls. */
export function semaphore(n) {
  let active = 0;
  const waiters = [];
  return async function withSlot(fn) {
    if (active >= n) await new Promise((r) => waiters.push(r));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      waiters.shift()?.();
    }
  };
}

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

/** One zip member as latin-1 text, or undefined when the zip has none (unzip exit 11). */
export async function member(zip, name) {
  try {
    const { stdout } = await execFileP("unzip", ["-p", "-C", zip, name], {
      encoding: "latin1",
      maxBuffer: 1 << 30,
    });
    return stdout.length ? stdout : undefined;
  } catch (e) {
    if (e.code === 11) return undefined;
    throw new Error(`unzip ${zip} ${name}: ${e.message}`);
  }
}

/**
 * The archive of one year from one source.
 *   source  { kind: "census" } | { kind: "mirror", remote } | { kind: "dir", path }
 *   year    1992 | 2000 | 2006
 *   net     a semaphore for network calls
 *   log     progress lines
 */
export function openArchive({ source, year, net, log }) {
  const retryLog = (what) => (attempt, wait, e) =>
    log(
      `retry: ${what} attempt ${attempt} failed (${e.message.slice(0, 200)}); waiting ${wait / 1000}s`,
    );
  let manifest = null;

  async function loadManifest() {
    if (source.kind === "census" || manifest) return manifest;
    const text =
      source.kind === "dir"
        ? readFileSync(join(source.path, manifestKey(year)), "utf8")
        : (
            await net(() =>
              execFileP("rclone", ["cat", `${source.remote}/${manifestKey(year)}`], {
                maxBuffer: 1 << 28,
              }),
            )
          ).stdout;
    manifest = parseManifest(text, year);
    return manifest;
  }

  /** Every county of a state (5-digit FIPS, sorted). */
  async function counties(st) {
    if (source.kind !== "census") return manifestCounties(await loadManifest(), st);
    const url = censusUrl(ARCHIVES[year].dir(st));
    return listCounties(
      async (attempt) =>
        (
          await net(() =>
            execFileP("curl", [...CURL, retryUrl(url, attempt)], { maxBuffer: 1 << 24 }),
          )
        ).stdout,
      st,
      `${year} ${st} at ${url}`,
      { onRetry: retryLog(`${year} ${st} listing`) },
    );
  }

  async function download(path, file, attempt) {
    if (existsSync(file)) return file;
    mkdirSync(dirname(file), { recursive: true });
    if (source.kind === "census")
      await net(() =>
        execFileP("curl", [...CURL, "-o", `${file}.part`, retryUrl(censusUrl(path), attempt)]),
      );
    else
      await net(() =>
        execFileP("rclone", [
          "copyto",
          `${source.remote}/${mirrorKey(year, path)}`,
          `${file}.part`,
          "--s3-no-check-bucket",
        ]),
      );
    renameSync(`${file}.part`, file);
    return file;
  }

  /**
   * A local copy (kept at `file`) of archive file `path` that passes `check` (and, from the
   * mirror or a directory, matches the manifest's sha256). A copy that fails
   * is dropped and fetched again; after the tries the error names the file.
   * A directory's file is read in place and never dropped.
   */
  async function get(path, file, check) {
    if (source.kind === "dir") {
      const at = join(source.path, mirrorKey(year, path));
      checkAgainst(manifestEntry(await loadManifest(), path), statSync(at).size, sha256File(at));
      await check(at);
      return at;
    }
    const entry = source.kind === "mirror" ? manifestEntry(await loadManifest(), path) : null;
    return fetchChecked(
      (attempt) => download(path, file, attempt),
      async (got) => {
        if (entry) checkAgainst(entry, statSync(got).size, sha256File(got));
        await check(got);
      },
      (got) => rmSync(got, { force: true }),
      { tries: 6, onRetry: retryLog(`${year} ${path}`) },
    ).catch((e) => {
      throw new Error(`${year} ${path}: unreadable after 6 tries: ${e.message}`);
    });
  }

  /** Whether `get` returns the source's own file (a directory), which must not be deleted. */
  const inPlace = source.kind === "dir";
  return { counties, get, inPlace, manifest: loadManifest };
}
