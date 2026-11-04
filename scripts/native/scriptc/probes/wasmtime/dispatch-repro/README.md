# scriptc: an untyped computed-key write makes typed method calls allocate

For the codebutler/scriptc fork (its issues are disabled). Build `p0.ts` and `p1.ts` with `scriptc build` and run both.

## Summary

One untyped computed-key write anywhere in a program makes every method call on every typed class allocate. `run()` below goes from 91 ms to 1374 ms (15×) when the program also contains this untyped module:

```js
// poison.mjs
export function poison(v) { for (const k of Object.keys(v)) v[k] = 1; return v; }
```

## Repro

```ts
// sink2.ts
export class Sink {
  buf: Uint8Array = new Uint8Array(1 << 16);
  len = 0;
  byte(x: number): Sink {
    if (this.len >= this.buf.length) {
      const next = new Uint8Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.len++] = x;
    return this;
  }
}
export function run(n: number): number {
  const s = new Sink();
  for (let i = 0; i < n; i++) s.byte(i & 0x7f).byte(1).byte(2);
  return s.len;
}
```

```ts
// p0.ts — clean
import { run } from "./sink2.ts";
const t = performance.now(); const n = run(5_000_000);
console.log("clean", Math.round(performance.now() - t), n);
```

```ts
// p1.ts — same, plus the untyped module
import { run } from "./sink2.ts";
// @ts-ignore
import { poison } from "./poison.mjs";
console.log(Object.keys(poison({ a: 0 })).length);
const t = performance.now(); const n = run(5_000_000);
console.log("with an untyped computed write elsewhere", Math.round(performance.now() - t), n);
```

| | ms |
|---|---|
| Node 26, p0 | 22 |
| scriptc, p0 | 91 |
| scriptc, p1 | 1374 |

## A second trigger, with no untyped code at all

`p2.ts` is fully typed. A string-keyed write into a nested record whose value
type includes a function (`tables[imp.module][imp.name] = new Foo()`, the
values `Fn | Foo`) puts the program on the same path:

| scriptc, same session | ms |
|---|---|
| p0 | 81 |
| p2 | 1254 |

What the trigger needs (each row the same program around a 3,000,000-call `run`):

| The one write elsewhere | ms |
|---|---|
| none | 50 |
| `r["a"][imp.name] = new Foo()`, values `Fn \| Foo` | 791–836 |
| the same, values `Foo \| Bar` (no function arm) | 51 |
| the same, values `number` | 50 |
| through a local `const inner = r["a"]`, values `number` | 60 |
| a flat `r[imp.name] = new Foo()`, values `Fn \| Foo` | 51 |
| the nested write with literal keys (`"p" \| "q"`) | 51 |

This one cost the Linux runtime's MMU pass 5.7 s of a 11.7 s boot. It came
from the dynamic loader filling `imports["GOT.mem"][name]` through a
`Record<string, Record<string, ImportValue>>`, where `ImportValue` includes
the function arm. Writing through typed locals
(`Record<string, WebAssembly.Global>`) took the pass back to 0.75 s.
`scriptc coverage --explain-dynamic` attributes the resulting
`%class.branchProperties` / `%prototype.data` helpers to the first method call
it lowered afterwards (a `this.bytes(...)` in an unrelated class), not to the
write.

## Where the time goes

With the computed write present, `s.byte(...)` is lowered through `class-callbacks.ts` (the observed-method path): `%callbackBag = %dyn.class.readProperties(receiver)`, then `dynKeyGet(bag, "byte")`, then `dyn.sameValue` against the original method before the direct call. For an instance with no own dynamic properties, the per-class `%class.readProperties:Sink` answers the absent case with `dyn.objCreate(%prototype.data.Sink())`, so every call allocates (and then releases) a fresh object only to read the method back from the prototype data. A profile is dominated by `scr_dyn_alloc` / `scr_dyn_release` / `scr_dyn_dispose`.

## Possible direction

The read-only method lookup doesn't need a new object when the instance's own table is absent. Reading the key from the receiver class's prototype data gives the same answer. Subclass receivers and the own-key checks that share `READ_PROPERTIES` need care. Better still, a per-class "prototype unchanged" stamp could let an unchanged method skip the dynamic read entirely.

## Found by

A large untyped JavaScript runtime (a Linux guest host) compiled with a typed TypeScript hot path: the typed code ran at the same speed as the untyped code until the one untyped write was removed.
