// p2.ts: no untyped code; one nested-record write with a string key, into a
// record whose value type has a function arm.
import { run } from "./sink2.ts";

class Foo {
  x = 1;
}
type Value = { bivarianceHack(...args: unknown[]): unknown }["bivarianceHack"] | Foo;
function parse(): { imports: { module: string; name: string }[] } {
  return { imports: [{ module: "a", name: "p" }] };
}
const info = parse();
const tables: Record<string, Record<string, Value>> = { a: {} };
for (const imp of info.imports) tables[imp.module][imp.name] = new Foo();
console.log(Object.keys(tables["a"]).length);

const t = performance.now();
const n = run(5_000_000);
console.log("with a typed nested-record write elsewhere", Math.round(performance.now() - t), n);
