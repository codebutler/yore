// 12,000 entries, then 30 reads: a record built by Object.fromEntries vs by keyed writes.
const N = 12000;
const names: string[] = [];
for (let i = 0; i < N; i++) names.push(`f${String(i)}`);
const fn = (x: number): number => x + 1;

let t = performance.now();
const entries: [string, unknown][] = names.map((n) => [n, fn]);
const a: Record<string, unknown> = Object.fromEntries(entries);
let hits = 0;
for (let i = 0; i < 30; i++) if (a[names[i * 7]] !== undefined) hits++;
console.log("fromEntries", Math.round(performance.now() - t), "ms", hits);

t = performance.now();
const b: Record<string, unknown> = {};
for (const n of names) b[n] = fn;
hits = 0;
for (let i = 0; i < 30; i++) if (b[names[i * 7]] !== undefined) hits++;
console.log("keyed writes", Math.round(performance.now() - t), "ms", hits);

t = performance.now();
const c = new Map<string, unknown>();
for (const n of names) c.set(n, fn);
hits = 0;
for (let i = 0; i < 30; i++) if (c.get(names[i * 7]) !== undefined) hits++;
console.log("Map", Math.round(performance.now() - t), "ms", hits);
