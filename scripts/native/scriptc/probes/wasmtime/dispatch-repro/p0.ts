import { run } from "./sink2.ts";
const t = performance.now();
const n = run(5_000_000);
console.log("clean", Math.round(performance.now() - t), n);
