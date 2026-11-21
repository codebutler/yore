// scripts/atlas/tiger/vintage-ladder.ts
// The vintage disc workflow's build step (.github/workflows/atlas-vintage-disc.yml):
// one year's build-tiger-edition.mjs, and for a shapefile year the DP
// ladder (dp-ladder.ts) from the year's row on, in the same job. The local
// national driver (shp-national.mjs) climbs the same ladder.
//
//   bun scripts/atlas/tiger/vintage-ladder.ts --year 2011 --states all \
//     --source uchicago --format street [--report <path>] [--cache <dir>]
//
// A record year builds once, at the build's own tolerance (no --dp-meters,
// so its record carries no `levers`), and exits with the build's code. A
// shapefile year builds at its row's `dpMeters`; a disc the CD gate refused
// (exit 1, its `<iso>.json` written and its ISO removed: the same test as
// shp-national.mjs) is built again at the next rung, and a disc still over
// at the last rung fails the step, its record left for the digest. Any
// other failure fails at once: a guard error is never retried at another
// tolerance. A refused rung's record is moved aside to `<iso>.dp<N>.json`,
// so the record at the disc's path is always the last rung's.
//
// --cache keeps the downloaded zips there for the next rung (the build's
// own --cache), only while another rung may follow and only when the
// directory's filesystem has `CACHE_MIN_FREE_BYTES` free: a national
// shapefile year is about 25 GB of zips, which the build otherwise deletes
// as it reads them. Without room the next rung downloads them again. The
// cache is deleted when the ladder ends. The workflow does not pass it: a
// container's free space is its VM's, not the host disk behind it, and the
// cache would be held through every year's first rung.
//
// --report appends one Markdown line per rung (its tolerance and size) and
// the outcome, for the step summary; `dp=<N>` goes to $GITHUB_OUTPUT when it
// is set.

import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CD_BYTES } from "./disc.ts";
import { ladderFrom, nextLadderStep, type Rung } from "./dp-ladder.ts";
import { isShpYear, shpYear } from "./shp-years.ts";

/** Free space a rung's zip cache needs: a national year's ~25 GB of zips, and room for the build beside them. */
export const CACHE_MIN_FREE_BYTES = 60 * 1024 ** 3;

/** What the ladder needs from the world, so a test can stand in for the builds. */
export interface LadderHost {
  /** Runs one build (`dpMeters` null: the build's own tolerance); resolves to its exit code. */
  build(dpMeters: number | null, cache: string | null): Promise<number>;
  /** The disc's `<iso>.json` size, or null when the build wrote none. */
  recordBytes(): number | null;
  /** Whether the ISO is at its path. */
  isoExists(): boolean;
  /** Moves a refused rung's record aside. */
  setAside(dpMeters: number): void;
  /** Free bytes where the cache would go. */
  freeBytes(): number;
  removeCache(): void;
  report(line: string): void;
}

export interface LadderResult {
  exit: number;
  /** The tolerance the shipped disc was built at; null for a record year or no disc. */
  dpMeters: number | null;
  tried: Rung[];
}

/**
 * Builds a year up its ladder: `start` null for a record year (one build),
 * else the row's `dpMeters`. `cache` is where zips may be kept between rungs.
 */
export async function runLadder(
  start: number | null,
  cache: string | null,
  host: LadderHost,
): Promise<LadderResult> {
  if (start === null) return { exit: await host.build(null, null), dpMeters: null, tried: [] };
  const rungs = ladderFrom(start);
  const keep = cache !== null && rungs.length > 1 && host.freeBytes() >= CACHE_MIN_FREE_BYTES;
  if (cache !== null && rungs.length > 1 && !keep)
    host.report(
      `- too little free space to keep the zips between rungs (needs ${String(CACHE_MIN_FREE_BYTES / 1024 ** 3)} GiB); a further rung downloads them again`,
    );
  const tried: Rung[] = [];
  try {
    for (;;) {
      const next = nextLadderStep(tried, CD_BYTES, start);
      if (next.kind === "ship") {
        host.report(`- ships at DP ${String(next.dpMeters)} m`);
        return { exit: 0, dpMeters: next.dpMeters, tried };
      }
      if (next.kind === "unshippable") {
        host.report(
          `- **over the CD at every rung tried** (${tried.map((r) => `${String(r.dpMeters)} m`).join(", ")}); not shippable, the owner's call`,
        );
        return { exit: 1, dpMeters: null, tried };
      }
      const dp = next.dpMeters;
      // A rung before this one was refused: its record goes aside.
      const prev = tried.at(-1);
      if (prev) host.setAside(prev.dpMeters);
      const exit = await host.build(dp, keep ? cache : null);
      const bytes = host.recordBytes();
      const refused = exit === 1 && bytes !== null && !host.isoExists();
      if (exit === 0 && bytes !== null) {
        host.report(`- DP ${String(dp)} m: ${bytes.toLocaleString("en-US")} bytes, fits the CD`);
        tried.push({ dpMeters: dp, isoBytes: bytes });
        continue;
      }
      if (refused) {
        host.report(
          `- DP ${String(dp)} m: ${bytes.toLocaleString("en-US")} bytes, over the CD (${CD_BYTES.toLocaleString("en-US")})`,
        );
        tried.push({ dpMeters: dp, isoBytes: bytes });
        continue;
      }
      host.report(`- DP ${String(dp)} m: the build failed (exit ${String(exit)})`);
      return { exit: exit === 0 ? 1 : exit, dpMeters: null, tried };
    }
  } finally {
    if (keep) host.removeCache();
  }
}

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../..");

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const arg = (k: string): string | null => {
    const i = argv.indexOf(k);
    return i === -1 ? null : (argv[i + 1] ?? null);
  };
  const year = Number(arg("--year"));
  const states = arg("--states") ?? "all";
  const source = arg("--source") ?? "census";
  const format = arg("--format") ?? "street";
  const reportPath = arg("--report");
  const cacheArg = arg("--cache");
  const cache = cacheArg === null ? null : resolve(cacheArg);
  const out = join(REPO, `data/atlas/_dist/atlas-${String(year)}.iso`);
  const start = isShpYear(year) ? shpYear(year).dpMeters : null;
  const report = (line: string): void => {
    console.log(`[ladder] ${line}`);
    if (reportPath) appendFileSync(reportPath, `${line}\n`);
  };
  const host: LadderHost = {
    build: (dp, c) =>
      new Promise((ok) => {
        for (const p of [out, `${out}.json`]) rmSync(p, { force: true });
        const cmd = [
          "scripts/atlas/build-tiger-edition.mjs",
          "--year",
          String(year),
          "--states",
          states,
          "--source",
          source,
          "--format",
          format,
          "--out",
          out,
          ...(dp === null ? [] : ["--dp-meters", String(dp)]),
          ...(c === null ? [] : ["--cache", c]),
        ];
        console.log(`[ladder] bun ${cmd.join(" ")}`);
        const p = spawn("bun", cmd, { cwd: REPO, stdio: "inherit", env: process.env });
        p.on("close", (code) => {
          ok(code ?? 1);
        });
      }),
    recordBytes: () =>
      existsSync(`${out}.json`)
        ? (JSON.parse(readFileSync(`${out}.json`, "utf8")) as { bytes: number }).bytes
        : null,
    isoExists: () => existsSync(out),
    setAside: (dp) => {
      if (existsSync(`${out}.json`)) renameSync(`${out}.json`, `${out}.dp${String(dp)}.json`);
    },
    freeBytes: () => {
      if (cache === null) return 0;
      mkdirSync(cache, { recursive: true });
      const s = statfsSync(cache);
      return s.bavail * s.bsize;
    },
    removeCache: () => {
      if (cache !== null) rmSync(cache, { recursive: true, force: true });
    },
    report,
  };
  const r = await runLadder(start, cache, host);
  if (r.dpMeters !== null && process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `dp=${String(r.dpMeters)}\n`);
  process.exit(r.exit);
}
