// The same checks run under Node's WebAssembly (api-test-node) and ours (scriptc).
import { readFileSync } from "node:fs";
import { YoreWebAssembly } from "./wasm-api.ts";

const WA = YoreWebAssembly;
const lines = [];
const out = (label, value) => {
  lines.push(
    `${label}: ${JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? `${v}n` : v))}`,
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
let x = {};
const imports = {
  env: {
    mix: (a, b, c, d) => a + Number(b) / 2 ** 32 + c + d,
    boom: (n) => {
      throw new Error(`boom ${n}`);
    },
    back: (n) => {
      reenterCalls++;
      return n > 0 ? x.reenter(n - 1) + 1 : 100;
    },
    base: 40,
    memory,
    table,
  },
};
const instance = new WA.Instance(module, imports);
x = instance.exports;
out("callMix", x.callMix(3));
out("indirect double", x.indirect(0, 21));
out("indirect triple", x.indirect(1, 21));
out("pair", x.pair(-5));
out("readBase", x.readBase());
out("bump", x.bump());
const counter = instance.exports.counter;
out("counter.value", counter.value);
counter.value = 41n;
out("bump after set", x.bump());
try {
  x.trap();
  out("trap", "no trap");
} catch (e) {
  out("trap is RuntimeError", e instanceof WA.RuntimeError);
}
try {
  x.throws(9);
} catch (e) {
  out("host exception passes through", e.message);
}
out("reenter", x.reenter(3));
out("reenter calls", reenterCalls);
new Int32Array(memory.buffer)[2] = 1234;
out("wasm reads memory", x.load(8));
x.store(16, 5678);
out("JS reads memory", new Int32Array(memory.buffer)[4]);
out("grow", memory.grow(1));
out("bytes after grow", memory.buffer.byteLength);
out("wasm grow", x.grow(1));
out("bytes after wasm grow", memory.buffer.byteLength);
const fromTable = table.get(1);
out("table.get(1)(5)", fromTable(5));
table.set(2, x.double);
out("indirect via set slot", x.indirect(2, 4));
out("table.grow", table.grow(2));
out("table.length", table.length);
out("table.get(3)", table.get(3));
out("same wrapper", table.get(0) === x.double);
for (const line of lines) console.log(line);
