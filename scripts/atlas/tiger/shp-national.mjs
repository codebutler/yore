// scripts/atlas/tiger/shp-national.mjs
// Drives the national TIGER/Line Shapefile editions, one year after another:
// mirror the year (mirror.mjs), survey it (survey-shp.ts), then build the
// street disc up the DP ladder (dp-ladder.ts: 4 m, then 8 m when 4 m is over
// the CD) with build-tiger-edition.mjs. Resumable: every step's outcome is
// kept in `<out>/shp-national.json`, and a rerun skips what already
// succeeded (the mirror is itself resumable, so a failed mirror step simply
// runs again). One year's failure is recorded and the next year goes on.
//
//   bun scripts/atlas/tiger/shp-national.mjs --out <dir> \
//     [--years all|2007,2008,…] [--states all|09,44] [--mirror <root>] \
//     [--steps mirror,survey,build] [--redo]
//
//   --out     where the discs, their records, the survey reports, the logs
//             and the state file go (one directory for every year)
//   --years   default every year with a row (shp-years.ts), oldest first
//   --states  default all; a subset builds a partial disc (for a dry run)
//   --mirror  the source mirror (default the NAS, sources.ts NAS_MIRROR)
//   --steps   which steps to run (default all three)
//   --redo    forget the recorded outcomes of the chosen years first
//
// Per year: the mirror runs with its defaults from the year's row (Census
// alone for a year read from Census: 2024, 2025); its exit 1 (a recorded
// Census mismatch, or an unmounted volume) or 3 (oracle samples unchecked)
// stops that year. The survey's exit 1 (a county the reader throws on)
// stops it too: the build would fail on that county after hours. Each rung
// builds `<out>/atlas-<y>-dp<N>.iso` without --allow-oversize, so a disc
// over the CD leaves its `<iso>.json` (the measurement) and no ISO; a rung
// is "over" only when that record exists and says so, and any other failure
// stops the year. ATLAS_POOL, ATLAS_NET and the other build variables pass
// through from the environment.
//
// At the end it prints every year's outcome, and for each shipped year whose
// tolerance differs from its row's `dpMeters`, the SHP_YEARS edit to make
// (the build reads the row; nothing here edits the source).

import { spawn } from "node:child_process";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nextLadderStep } from "./dp-ladder.ts";
import { SHP_YEARS, shpYear } from "./shp-years.ts";
import { NAS_MIRROR, checkMirrorRoot } from "./sources.ts";

/** @import {Rung} from "./dp-ladder.ts" */

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../..");
const STEPS = ["mirror", "survey", "build"];

/**
 * @typedef {{exit: number, at: string}} StepOutcome
 * @typedef {{exit: number, at: string, dpMeters: number, isoBytes: number | null}} RungOutcome
 * @typedef {{kind: "ship", dpMeters: number, isoBytes: number, iso: string} | {kind: "unshippable", tried: Rung[]} | {kind: "failed", step: string, exit: number}} Verdict
 * @typedef {{mirror?: StepOutcome, survey?: StepOutcome, rungs?: RungOutcome[], verdict?: Verdict}} YearState
 */

function main() {
  const argv = process.argv.slice(2);
  /** @param {string} k
   * @param {string} [d] */
  const arg = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d;
  };
  const outArg = arg("--out");
  if (!outArg) {
    console.error(
      "usage: bun scripts/atlas/tiger/shp-national.mjs --out <dir> [--years all|2007,…] [--states all|09,44] [--mirror <root>] [--steps mirror,survey,build] [--redo]",
    );
    process.exit(2);
  }
  const out = resolve(outArg);
  const mirror = arg("--mirror", NAS_MIRROR) ?? NAS_MIRROR;
  const states = arg("--states", "all") ?? "all";
  const allYears = Object.keys(SHP_YEARS).map(Number);
  const yearsArg = arg("--years", "all") ?? "all";
  const years = yearsArg === "all" ? allYears : yearsArg.split(",").map(Number);
  for (const y of years) shpYear(y); // throws on a year with no row
  const steps = (arg("--steps", STEPS.join(",")) ?? "").split(",");
  for (const s of steps) if (!STEPS.includes(s)) throw new Error(`unknown step ${s}`);
  // The same mount check the mirror makes, for the output directory.
  checkMirrorRoot(out, (p) => (existsSync(p) ? statSync(p).dev : null));
  mkdirSync(join(out, "logs"), { recursive: true });
  const statePath = join(out, "shp-national.json");
  /** @type {{years: Record<string, YearState>}} */
  const state = existsSync(statePath)
    ? /** @type {never} */ (JSON.parse(readFileSync(statePath, "utf8")))
    : { years: {} };
  const save = () => {
    writeFileSync(`${statePath}.part`, JSON.stringify(state, null, 1) + "\n");
    renameSync(`${statePath}.part`, statePath);
  };
  return { out, mirror, states, years, steps, state, save, redo: argv.includes("--redo") };
}

/**
 * Runs one command with its output in a log file; resolves to its exit code.
 * @param {string[]} cmd
 * @param {string} log
 */
function run(cmd, log) {
  return new Promise((ok) => {
    const file = createWriteStream(log, { flags: "a" });
    file.write(`\n$ ${cmd.join(" ")}  # ${new Date().toISOString()}\n`);
    const p = spawn(cmd[0] ?? "bun", cmd.slice(1), { cwd: REPO, env: process.env });
    p.stdout.pipe(file, { end: false });
    p.stderr.pipe(file, { end: false });
    p.on("close", (code) => {
      file.end(() => {
        ok(code ?? 1);
      });
    });
  });
}

const now = () => new Date().toISOString();

async function drive() {
  const { out, mirror, states, years, steps, state, save, redo } = main();
  for (const y of years) {
    const key = String(y);
    if (redo) state.years[key] = {};
    const ys = (state.years[key] ??= {});
    if (ys.verdict?.kind === "ship" || ys.verdict?.kind === "unshippable") {
      console.log(`[${key}] done earlier: ${ys.verdict.kind}`);
      continue;
    }
    delete ys.verdict;
    /** @param {string} step */
    const log = (step) => join(out, "logs", `${key}-${step}.log`);
    /** @param {string} step
     * @param {number} exit */
    const fail = (step, exit) => {
      ys.verdict = { kind: "failed", step, exit };
      save();
      console.log(`[${key}] ${step} failed (exit ${String(exit)}); see ${log(step)}`);
    };

    if (steps.includes("mirror") && ys.mirror?.exit !== 0) {
      console.log(`[${key}] mirror …`);
      const exit = await run(
        [
          "bun",
          "scripts/atlas/tiger/mirror.mjs",
          "--year",
          key,
          "--states",
          states,
          "--mirror",
          mirror,
        ],
        log("mirror"),
      );
      ys.mirror = { exit, at: now() };
      save();
      if (exit !== 0) {
        fail("mirror", exit);
        continue;
      }
    }

    if (steps.includes("survey") && ys.survey?.exit !== 0) {
      console.log(`[${key}] survey …`);
      const report = join(out, `survey-${key}.json`);
      const exit = await run(
        [
          "bun",
          "scripts/atlas/tiger/survey-shp.ts",
          "--year",
          key,
          "--mirror",
          mirror,
          "--states",
          states,
          "--out",
          report,
        ],
        log("survey"),
      );
      ys.survey = { exit, at: now() };
      save();
      if (exit !== 0) {
        fail("survey", exit);
        continue;
      }
    }

    if (!steps.includes("build")) continue;
    // Rungs that finished (fit or over) count; a failed rung is built again.
    ys.rungs = (ys.rungs ?? []).filter((r) => r.isoBytes !== null);
    for (;;) {
      const next = nextLadderStep(
        ys.rungs.map((r) => ({ dpMeters: r.dpMeters, isoBytes: r.isoBytes ?? 0 })),
      );
      if (next.kind === "ship") {
        const iso = join(out, `atlas-${key}-dp${String(next.dpMeters)}.iso`);
        ys.verdict = { kind: "ship", dpMeters: next.dpMeters, isoBytes: next.isoBytes, iso };
        save();
        console.log(
          `[${key}] ships at DP ${String(next.dpMeters)} m: ${String(next.isoBytes)} bytes, ${iso}`,
        );
        break;
      }
      if (next.kind === "unshippable") {
        ys.verdict = { kind: "unshippable", tried: [...next.tried] };
        save();
        console.log(
          `[${key}] over the CD at every rung (${next.tried.map((r) => `${String(r.dpMeters)} m: ${String(r.isoBytes)}`).join(", ")}); its part sizes are in each rung's .json`,
        );
        break;
      }
      const iso = join(out, `atlas-${key}-dp${String(next.dpMeters)}.iso`);
      for (const p of [iso, `${iso}.json`]) rmSync(p, { force: true });
      console.log(`[${key}] build at DP ${String(next.dpMeters)} m …`);
      const exit = await run(
        [
          "bun",
          "scripts/atlas/build-tiger-edition.mjs",
          "--year",
          key,
          "--states",
          states,
          "--format",
          "street",
          "--mirror",
          mirror,
          "--dp-meters",
          String(next.dpMeters),
          "--out",
          iso,
        ],
        log(`build-dp${String(next.dpMeters)}`),
      );
      // The record is the measurement: it exists for a disc that fit (exit
      // 0) and for one the CD gate refused (exit 1, the ISO removed).
      /** @type {number | null} */
      let isoBytes = null;
      if (existsSync(`${iso}.json`))
        isoBytes = /** @type {{bytes: number}} */ (
          JSON.parse(readFileSync(`${iso}.json`, "utf8"))
        ).bytes;
      const over = exit === 1 && isoBytes !== null && !existsSync(iso);
      ys.rungs.push({
        exit,
        at: now(),
        dpMeters: next.dpMeters,
        isoBytes: exit === 0 || over ? isoBytes : null,
      });
      save();
      if (!(exit === 0 || over) || isoBytes === null) {
        fail(`build-dp${String(next.dpMeters)}`, exit);
        break;
      }
    }
  }

  console.log("\nyear  outcome");
  for (const y of years) {
    const v = state.years[String(y)]?.verdict;
    if (!v) {
      console.log(`${String(y)}  not finished`);
      continue;
    }
    if (v.kind === "ship") {
      const row = shpYear(y).dpMeters;
      console.log(
        `${String(y)}  ships at DP ${String(v.dpMeters)} m, ${String(v.isoBytes)} bytes${row === v.dpMeters ? "" : `  -> edit SHP_YEARS[${String(y)}].dpMeters from ${String(row)} to ${String(v.dpMeters)} (scripts/atlas/tiger/shp-years.ts)`}`,
      );
    } else if (v.kind === "unshippable")
      console.log(
        `${String(y)}  NOT SHIPPABLE: over the CD at DP ${v.tried.map((r) => String(r.dpMeters)).join(" and ")} m; owner's call`,
      );
    else console.log(`${String(y)}  failed at ${v.step} (exit ${String(v.exit)})`);
  }
}

await drive();
