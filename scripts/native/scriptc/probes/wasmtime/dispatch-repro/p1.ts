import { run } from "./sink2.ts";
// @ts-ignore
import { poison } from "./poison.mjs";
console.log(Object.keys(poison({ a: 0 })).length);
const t = performance.now(); const n = run(5_000_000);
console.log("with an untyped computed write elsewhere", Math.round(performance.now() - t), n);
