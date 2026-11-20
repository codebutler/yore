// scripts/atlas/tiger/oracle-iso.ts
// The composite router oracle (oracle.ts) on a built edition disc, with the
// statewide test's options (oracle.test.ts): the disc read as the worker
// reads it, every leg routed both ways, the report printed.
//
//   bun scripts/atlas/tiger/oracle-iso.ts <iso> [--pairs 150] [--far 30000]
//
// Exits 1 on any mixed pair, miss or leg with no route within the budget
// (or fewer routable pairs than asked for); 0 otherwise.

import { readFileSync } from "node:fs";
import { oracleFailures, reportLines, runOracle, STATEWIDE } from "./oracle.ts";
import { routingFixtureFromIso } from "./routing-fixture.ts";

/** The command line: the disc's path and the run's pair count and far distance. */
export function parseOracleArgs(argv: readonly string[]): {
  iso: string;
  pairs: number;
  farMeters: number;
} {
  let iso: string | null = null;
  let pairs: number = STATEWIDE.pairs;
  let farMeters: number = STATEWIDE.farMeters;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const num = (): number => {
      const v = Number(argv[++i]);
      if (!Number.isInteger(v) || v <= 0) throw new Error(`${String(a)} needs a positive integer`);
      return v;
    };
    if (a === "--pairs") pairs = num();
    else if (a === "--far") farMeters = num();
    else if (a?.startsWith("--")) throw new Error(`unknown option ${a}`);
    else if (iso === null && a !== undefined) iso = a;
    else throw new Error(`unexpected argument ${String(a)}`);
  }
  if (iso === null) throw new Error("no disc given");
  return { iso, pairs, farMeters };
}

if (import.meta.main) {
  let args: ReturnType<typeof parseOracleArgs>;
  try {
    args = parseOracleArgs(process.argv.slice(2));
  } catch (err) {
    console.error((err as Error).message);
    console.error("usage: bun scripts/atlas/tiger/oracle-iso.ts <iso> [--pairs 150] [--far 30000]");
    process.exit(2);
  }
  const { meta, fixture } = await routingFixtureFromIso(new Uint8Array(readFileSync(args.iso)));
  const label = `${meta.tiger.states.join("+")} ${String(meta.tiger.year)}`;
  console.log(`oracle ${label}: ${String(fixture.all.length)} routable chains`);
  const t = await runOracle(fixture, {
    ...STATEWIDE,
    pairs: args.pairs,
    farMeters: args.farMeters,
    progress: (m) => {
      console.log(`oracle ${label}: ${m}`);
    },
  });
  for (const l of reportLines(label, t)) console.log(l);
  const failures = oracleFailures(t, args.pairs);
  if (failures.length) {
    console.log(`FAIL: ${failures.join(", ")}`);
    process.exit(1);
  }
  console.log("PASS");
}
