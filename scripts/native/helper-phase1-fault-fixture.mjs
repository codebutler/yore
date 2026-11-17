#!/usr/bin/env bun
import assert from "node:assert/strict";

let reportedPid = 0;
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
  if (args[index] === "--reported-pid" && args[index + 1]) reportedPid = Number(args[++index]);
  else throw new Error(`Unknown or incomplete option: ${String(args[index])}`);
}
assert.ok(Number.isSafeInteger(reportedPid) && reportedPid > 1);

const ownedChild = Bun.spawn(["/bin/sleep", "30"], {
  stdin: "ignore",
  stdout: "ignore",
  stderr: "ignore",
});
console.log(
  `PHASE1_FIXTURE ${JSON.stringify({ schema: 1, fixturePid: process.pid, ownedChildPid: ownedChild.pid })}`,
);
console.log(
  `PHASE1_READY ${JSON.stringify({
    schema: 1,
    helperPid: process.pid,
    childPid: reportedPid,
    session: "1",
    generation: "1",
  })}`,
);
await ownedChild.exited;
