# scriptc: gaps the Linux boot found

For the codebutler/scriptc fork. Build each file with `scriptc build <file>`
and compare with `node <file>`.

## `number-adapter.ts`: the builtin `Number` as a union-typed function

```ts
type Convert = (value: number | bigint) => number | bigint;
const toWord: Convert = bits == 32 ? Number : BigInt;
toWord(7);
```

Node prints `number 7`. The scriptc executable throws `TypeError: a 'number'
value is not representable in the target union (a value narrowed or asserted
past it still held it)`: the generated adapter around `Number` rejects
`Number`'s own result. The Linux runtime's `Ulong` was this line; it is now
written as `(value) => Number(value)`.

## `int-mod.ts`: `%` between int32 values, coerced back to int32

20,000,000 iterations each, in function scope (macOS arm64, release build):

| Loop | scriptc | Node 26 |
|---|---|---|
| `s = (s + i) % 1000003` (doubles) | 87 ms | 79 ms |
| `s = ((s + i) \| 0) % 1000003 \| 0` | 216 ms | 79 ms |
| `s = (s + i) & 0xfffff` | 13 ms | 14 ms |
| `s = ((s ^ i) * 31) >>> 0` | 20 ms | 27 ms |

LLVM turns the remainder into a magic-number multiply, but scriptc then turns
the result back into a double (`select(rem == 0, dividend * 0.0, rem)`) to
keep JavaScript's `-0`, and the trailing `| 0` runs the full double-to-int32
conversion, about 14 instructions. ToInt32 maps `-0` to `0`, so when a `%`
feeds `| 0`, `>>> 0` or a bitwise operator the double round trip can be
dropped and the value kept in integer registers.

## `record-view.ts`: a record built by `Object.fromEntries`

12,000 entries, then 30 reads by key:

| Built with | scriptc | Node 26 |
|---|---|---|
| `Object.fromEntries(entries)` | 41 ms | 5 ms |
| keyed writes into `{}` | 2 ms | 1 ms |
| a `Map` | 0 ms | 1 ms |

`Object.fromEntries` over `unknown` values makes a dynamic object, and a
dynamic object held as a typed `Record<string, unknown>` is read through a live
view (`sc_dyn_key_get` → `sc_ldr_N_materialize`) that converts every entry on
each read. In the Linux boot this was `WebAssembly.Instance.exports` for
vmlinux (11,927 exports), read by name a few dozen times in each of the boot's
60 workers: half of the boot's CPU cycles. Building the exports with keyed
writes took the warm boot from 6.6 s to 3.6 s.
