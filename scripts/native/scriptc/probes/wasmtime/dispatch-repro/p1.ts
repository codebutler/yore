import { run } from "./sink2.ts";
// oxlint-disable-next-line typescript/ban-ts-comment -- Preserve this historical compiler repro's untyped JavaScript import without requiring a current TypeScript error.
// @ts-ignore
import { poison } from "./poison.mjs";
// oxlint-disable-next-line typescript/no-unsafe-argument -- Consuming the untyped computed-write result is the regression stimulus.
console.log(Object.keys(poison({ a: 0 })).length);
const t = performance.now();
const n = run(5_000_000);
console.log("with an untyped computed write elsewhere", Math.round(performance.now() - t), n);
