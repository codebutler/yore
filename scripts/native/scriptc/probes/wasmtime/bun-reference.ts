const bytes = await Bun.file(process.argv[2]).arrayBuffer();
let instance!: WebAssembly.Instance;
const exp = () => instance.exports as Record<string, (x: number) => number>;
const env = { host: (x: number) => exp().inc(x), tick: (a: number) => a + 1 };
({ instance } = await WebAssembly.instantiate(bytes, { env }));
const N = 1_000_000;
let t = performance.now();
let acc = 0;
for (let i = 0; i < N; i++) acc += exp().run(i);
let ms = performance.now() - t;
console.log(
  `BUN RATE export->import->export: ${String(Math.round(N / (ms / 1000)))} round trips/s (acc ${String(acc)})`,
);
t = performance.now();
const r = exp().loop_import(N);
ms = performance.now() - t;
console.log(
  `BUN RATE wasm->JS import calls: ${String(Math.round(N / (ms / 1000)))} calls/s (result ${String(r)})`,
);
