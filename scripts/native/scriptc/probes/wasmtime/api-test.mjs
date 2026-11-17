// The same checks run under Node's WebAssembly (api-test-node) and ours (scriptc).
import { readFileSync } from "node:fs";
import { YoreWebAssembly } from "./wasm-api.ts";

const WA = YoreWebAssembly;
/** @type {string[]} */
const lines = [];
/** @param {string} label @param {unknown} value */
const out = (label, value) => {
  lines.push(
    `${label}: ${JSON.stringify(value, (/** @type {string} */ _k, /** @type {unknown} */ v) => (typeof v === "bigint" ? `${String(v)}n` : v))}`,
  );
};

const bytes = new Uint8Array(readFileSync(process.argv[2]));
out("validate", WA.validate(bytes));
out("validate garbage", WA.validate(new Uint8Array([0, 1, 2, 3])));
const module = new WA.Module(bytes);
out("imports", WA.Module.imports(module));
out(
  "exports",
  WA.Module.exports(module).map((e) => `${e.name}:${e.kind}`),
);

const memory = new WA.Memory({ initial: 1, maximum: 10 });
const table = new WA.Table({ element: "anyfunc", initial: 4 });
let reenterCalls = 0;
/** @type {Record<string,unknown>} */
let x = {};
/** @param {string} name @param {...unknown} args @returns {unknown} */
function callExport(name, ...args) {
  const fn = x[name];
  if (typeof fn !== "function") throw new TypeError(`Wasm export ${name} is not callable`);
  return Reflect.apply(fn, x, args);
}
const imports = {
  env: {
    mix: (
      /** @type {number} */ a,
      /** @type {bigint} */ b,
      /** @type {number} */ c,
      /** @type {number} */ d,
    ) => a + Number(b) / 2 ** 32 + c + d,
    boom: (/** @type {number} */ n) => {
      throw new Error(`boom ${String(n)}`);
    },
    back: (/** @type {number} */ n) => {
      reenterCalls++;
      if (n <= 0) return 100;
      const value = callExport("reenter", n - 1);
      if (typeof value !== "number") throw new TypeError("Wasm reenter result is not numeric");
      return value + 1;
    },
    base: 40,
    memory,
    table,
  },
};
const instance = new WA.Instance(module, imports);
x = instance.exports;
out("callMix", callExport("callMix", 3));
out("indirect double", callExport("indirect", 0, 21));
out("indirect triple", callExport("indirect", 1, 21));
out("pair", callExport("pair", -5));
out("readBase", callExport("readBase"));
out("bump", callExport("bump"));
const counter = instance.exports.counter;
if (!(counter instanceof WA.Global)) throw new TypeError("Wasm counter export is not a Global");
out("counter.value", counter.value);
counter.value = 41n;
out("bump after set", callExport("bump"));
try {
  callExport("trap");
  out("trap", "no trap");
} catch (e) {
  out("trap is RuntimeError", e instanceof WA.RuntimeError);
}
try {
  callExport("throws", 9);
} catch (e) {
  out("host exception passes through", e instanceof Error ? e.message : String(e));
}
out("reenter", callExport("reenter", 3));
out("reenter calls", reenterCalls);
new Int32Array(memory.buffer)[2] = 1234;
out("wasm reads memory", callExport("load", 8));
callExport("store", 16, 5678);
out("JS reads memory", new Int32Array(memory.buffer)[4]);
out("grow", memory.grow(1));
out("bytes after grow", memory.buffer.byteLength);
out("wasm grow", callExport("grow", 1));
out("bytes after wasm grow", memory.buffer.byteLength);
const fromTable = table.get(1);
if (!fromTable) throw new Error("Wasm table slot 1 is empty");
out("table.get(1)(5)", fromTable(5));
table.set(2, x.double);
out("indirect via set slot", callExport("indirect", 2, 4));
out("table.grow", table.grow(2));
out("table.length", table.length);
out("table.get(3)", table.get(3));
out("same wrapper", table.get(0) === x.double);
for (const line of lines) console.log(line);
