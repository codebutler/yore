#!/usr/bin/env bun
// A fresh Bun process per shard bounds the number of test realms and child
// processes a --parallel worker sees. Each shard keeps test.mjs's crash and
// timeout retry behavior. A failing shard does not stop the others: whoever has
// waited for the runner sees every failure at once.

import { selectTestPlan } from "./test-selection.mjs";

const requested = process.argv.slice(2);
const plan = selectTestPlan(requested, process.env);

if (plan.mode === "legacy-migrations") {
  const kept = new Set(plan.paths);
  const skipped = requested.filter((path) => !path.startsWith("-") && !kept.has(path));
  if (skipped.length) console.log(`Unchanged migration fixtures skipped: ${skipped.join(", ")}`);
} else if (plan.mode === "scoped") {
  console.log(`Scoped PR test selection: ${plan.reason}`);
  if (plan.paths.length === 0) {
    console.log("No unit tests affected by changed files; skipping bun test.");
    process.exit(0);
  }
} else if (process.env.GITHUB_ACTIONS === "true") {
  console.log(`Running full test suite: ${plan.reason}`);
}

const targetArgs =
  plan.mode === "scoped"
    ? [...plan.flags, ...plan.paths.map((file) => (file.startsWith("./") ? file : `./${file}`))]
    : [...plan.flags, ...plan.paths];

const shards =
  plan.mode === "scoped"
    ? plan.paths.length <= 250
      ? 1
      : Math.min(4, Math.ceil(plan.paths.length / 250))
    : 4;

if (shards === 1) {
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/test.mjs`, ...targetArgs], {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  process.exit(await child.exited);
}

const failed = [];
for (let shard = 1; shard <= shards; shard++) {
  console.log(`\nRunning test shard ${String(shard)}/${String(shards)}`);
  const child = Bun.spawn(
    [
      process.execPath,
      `${import.meta.dir}/test.mjs`,
      `--shard=${String(shard)}/${String(shards)}`,
      ...targetArgs,
    ],
    { stdin: "inherit", stdout: "inherit", stderr: "inherit" },
  );
  if ((await child.exited) !== 0) failed.push(shard);
}
if (failed.length) {
  console.error(`\nFailed in test shard ${failed.join(", ")} of ${String(shards)}`);
  process.exit(1);
}
