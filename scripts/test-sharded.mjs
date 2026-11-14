#!/usr/bin/env bun
// A fresh Bun process per shard bounds the number of test realms and child
// processes a --parallel worker sees. Each shard keeps test.mjs's crash and
// timeout retry behavior; a failing shard stops the suite.

const paths = process.argv.slice(2);
for (let shard = 1; shard <= 4; shard++) {
  console.log(`\nRunning test shard ${String(shard)}/4`);
  const child = Bun.spawn(
    [process.execPath, `${import.meta.dir}/test.mjs`, `--shard=${String(shard)}/4`, ...paths],
    { stdin: "inherit", stdout: "inherit", stderr: "inherit" },
  );
  const code = await child.exited;
  if (code !== 0) process.exit(code);
}
