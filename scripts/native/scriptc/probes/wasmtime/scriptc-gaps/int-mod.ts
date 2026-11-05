const N = 20_000_000;
function fmod(): number {
  let s = 0;
  for (let i = 0; i < N; i++) s = (s + i) % 1000003;
  return s;
}
function imod(): number {
  let s = 0;
  for (let i = 0; i < N; i++) s = (((s + i) | 0) % 1000003) | 0;
  return s;
}
function mask(): number {
  let s = 0;
  for (let i = 0; i < N; i++) s = (s + i) & 0xfffff;
  return s;
}
function ushr(): number {
  let s = 0;
  for (let i = 0; i < N; i++) s = ((s ^ i) * 31) >>> 0;
  return s;
}
for (const [name, f] of [
  ["fmod", fmod],
  ["int32 mod", imod],
  ["and-mask", mask],
  ["ushr", ushr],
] as const) {
  const t = performance.now();
  const s = f();
  console.log(name.padEnd(10), (performance.now() - t).toFixed(0).padStart(4), "ms", s);
}
