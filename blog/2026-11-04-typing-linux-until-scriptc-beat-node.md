---
title: "Typing the Linux runtime until scriptc beat Node"
date: 2026-11-04T21:24:00Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq"
tags: [native, scriptc, wasmtime, linux, typescript, performance]
summary: >
  A Linux guest booted inside a scriptc executable in 14 seconds, three times
  slower than Node. Converting its runtime to strict TypeScript, then
  measuring instead of guessing, took it to 3.6 seconds — faster than Node.
  Two of the three big costs were one line each.
---

The native Yore desktop is supposed to be one executable: TypeScript compiled
ahead of time by scriptc (our fork of an AOT TypeScript-to-native compiler),
with third-party wasm running on Wasmtime instead of a browser engine. The
proof that this can carry real weight was the Linux guest — nix-wasm's runtime
booting `vmlinux.wasm`, a 47 MB initramfs and busybox to a shell prompt.

It booted. It took 14 seconds. Node boots the same runtime in 4.

This is how that number became 3.6 seconds, and how many of the theories
along the way were wrong.

![Bar chart of warm boot times to a shell prompt: JavaScript runtime in scriptc 11.2–11.7 s, typed runtime at first 11.6–11.7 s, after typing one dynamic-loader write 7.1 s, after building the exports record with keyed writes 3.6 s, Node 26 4.5–5.0 s](./assets/typing-linux-until-scriptc-beat-node/boot-times.svg)

## scriptc has two speeds

The first thing to understand about scriptc is that it is two compilers. Code
whose types it can lay out compiles to direct native calls and field reads.
Anything it can't — untyped JavaScript, `unknown`, unions it has no layout for
— runs in a boxed dynamic tier, where every property access is a lookup.

The Linux runtime was JavaScript with JSDoc. scriptc treats a `.js` file as
untyped on purpose (unchecked callers might pass anything), so JSDoc buys
nothing: the whole runtime ran in the slow tier. One function made the point.
`exec_hash`, an FNV-1a over the 4.4 MB busybox image, took **54 seconds of a
68-second boot** — about a second for each of 56 execs. The same function in
a `.ts` file takes 6 ms.

So the plan stopped being "patch the compiler" and became "make the runtime
real TypeScript". The softmmu pass (the instrumenter that rewrites every guest
memory access through a page table) went first, and alone it dropped from
6.5 s to 0.41 s. Then the whole runtime moved to strict TypeScript in
nix-wasm, upstream, in three PRs: rename and type everything (#255), drop the
lib.dom types the engine leaned on (#256), and tighten the types that were
merely plausible (#257).

## 102 errors that were really nine

Type-clean under `tsc` is not compilable under scriptc. The first build of
the typed runtime got past type checking and stopped with 102 lowering
errors: method calls "not supported yet", assignments "to non-variables",
classes whose construction had "no lowering".

Almost all of it was cascade. scriptc rejects a class if one member has a type
it can't lay out, and then every use of that class fails too. `Vring.writeIn`
took `bytes: ArrayLike<number>`; that one parameter killed the `Vring` class
and with it about 25 errors across every virtio device. A `Uint8Array |
ArrayLike<number> | ArrayBuffer` parameter killed the vsock connection class.
Bare `Function` types killed the dynamic loader. Fixing nine roots took 102 to
16, and the fixes were ones the code deserved anyway: `Uint8Array` where
every caller already passed one, precise wasm function types instead of
`Function`, a `HostCallbacks` interface instead of a record written through
`host_callbacks[method] = …`.

The last few were real limits of scriptc, kept out of upstream in a variant
script:

- A dynamic value becomes a typed function only by *assignment from `any`*,
  and only to a fixed-arity type. A checked cast fails, a type guard fails,
  and a rest-parameter type (`(...args) => R`) fails.
- A typed view of a wasm function is a *new* function. Hand it to another
  module as an import and the wasm-to-wasm link becomes a host round trip on
  every syscall. The probe's WebAssembly API grew an `ExportRef` that carries
  the export itself through typed code.
- `Ulong = bits == 32 ? Number : BigInt` compiled, and then threw at startup:
  scriptc's adapter around the builtin `Number`, viewed as `(number | bigint)
  => number | bigint`, rejects `Number`'s own result as "not representable in
  the target union".

## The boot finds a bug Node never saw

With the build green, the kernel started, set up two virtio queues, and died:

```
Wasm crash: TypeError: expected number at $[2], got bigint
```

That was a real bug in the runtime. vmlinux declares
`wasm_virtio_setup_queue`'s ring addresses as i64 even in the 32-bit build, so
they arrive as bigints — and the runtime typed them `number`. Node never
checks a parameter type; scriptc's typed host callbacks do. The first fix put
`bigint` on the wrong parameter of `wasm_virtio_config_read` (the offset, not
the buffer address), and the next boot said so: `expected bigint at $[1], got
number`. Reading the import section of `vmlinux.wasm` instead of guessing from
the parameter names settled it.

Then a `Proxy` (the weak-GOT import table, which answered any name with a zero
global) had no lowering, and was rebuilt from the module's own import list.
Then the typed runtime booted to a prompt, in 11.7 seconds warm.

That was no faster than the untyped JavaScript runtime.

## A pass that is fast alone and slow in company

The softmmu pass took 0.41 s measured alone and 5.7 s inside the boot. The
same code. We had seen this shape before: one untyped computed-key write
anywhere in a program (`v[k] = 1`) makes scriptc treat every class instance
as possibly carrying its own properties, so every typed method call first
looks itself up in a property bag and allocates — a 15× slowdown in a
small repro.

The typed runtime had no untyped code left on that path, though, and every
guess about where the trigger was missed. Typing `Cursor`'s methods: no.
Renaming its `name()` method in case `Function.prototype.name` confused
something: no. Removing the `TextDecoder` call that `scriptc coverage`
attributed the slowdown to: no. `coverage --explain-dynamic` pins the
property-bag helpers on the first call site it lowered *after* deciding a
class needed them, which is not where the decision came from. Half a dozen builds
at three minutes each went into single guesses.

What worked was deletion. A small program that runs only the pass, plus one
import at a time, found the module (`dylink.ts` alone: 3 s). Replacing method
bodies with `throw` found the method (`load()`). Truncating `load()`'s body
statement by statement found the line:

```ts
imports["GOT.mem"][imp.name] = g(/* … */);
```

A fully typed write — but a string key into a *nested* record whose value type
(`ImportValue`) includes a function arm. Any one of those three ingredients
missing and it's fast; all three and the whole program's dispatch goes slow.
Writing the GOT tables through typed locals (`Record<string,
WebAssembly.Global>`) took the pass back to 0.75 s and the boot to 7.1 s. The
repro went into the scriptc fork's report next to the first one.

## The theories about the last two seconds

7.1 s against Node's 5. The obvious suspect was Wasmtime itself, and it was
tested properly this time:

- A hand-assembled wasm loop of loads, stores and arithmetic: Wasmtime 193 ms,
  V8 645 ms. (V8 had never left its baseline tier in one long call; warmed up,
  V8 179 ms. Cranelift 8% behind TurboFan — not two seconds.)
- 300 timed `memory.atomic.wait32` calls at each of three durations:
  identical overshoot in both.
- A worker-to-main-to-worker handoff, the shape of a guest context switch:
  scriptc 4–5 µs, Node 8 µs.
- Host calls: fewer than 2,000 in the whole boot.

Along the way one wrong diagnosis made it into a reply: a loop ran 2.5× slower
under scriptc and the explanation offered was floating-point `%`. Measuring it
showed plain `%` matched Node; the slow case was `(x | 0) % m | 0`, where
scriptc preserves JavaScript's `-0` by turning the result back into a double
and then runs a full double-to-int32 conversion on it. That's a real compiler
opportunity, but not the one first described.

Then the profile. macOS `sample` hangs on this 20 MB binary every time;
`xctrace record --template "Time Profiler"` does not. The first export
reported zero samples because the stack element is `tagged-backtrace`, not
`backtrace`. Once parsed, the profile was unambiguous: two thirds of all
samples in scriptc's dynamic-object runtime, `sc_dyn_key_get` →
`sc_ldr_7_materialize`. Bucketed by thread, every one of the boot's 60 worker
threads spent the same ~55 ms in it, starting 21 ms after the thread did, and
the threads started strictly one after another, 75 ms apart.

Something every worker does at startup. Every worker instantiates
`vmlinux.wasm`, and vmlinux exports **11,927** names.

The probe's `Instance` built its exports like this:

```ts
this.exports = Object.fromEntries(entries);
```

`Object.fromEntries` over `unknown` values produces a dynamic object. Stored
in a field typed `Record<string, unknown>`, scriptc reads it through a live
view, and the view converts every entry on each read so it stays current. The
runtime's binder reads vmlinux's exports by name a few dozen times. In
isolation: 30 reads of a 12,000-entry record take 41 ms built with
`fromEntries`, 2 ms built with keyed writes, 5 ms and 1 ms in Node.

Two wrong fixes went first. Reading each import namespace once into a `Map`
was correct and saved half a second. Dropping an `Object.freeze` on the
exports, on the theory that freezing made the record dynamic, changed nothing
at all. Writing the exports name by name into `{}` did:

| Warm boot to a shell prompt, one session | Time |
|---|---|
| Node 26, same runtime commit | 4.54–5.05 s |
| scriptc, JavaScript runtime | 11.2–11.7 s |
| scriptc, typed runtime | **3.60–3.61 s** |

The boot's CPU cycles halved, from 22 to 11 billion. With an empty code cache
it is still 7 seconds, because Wasmtime compiles vmlinux and busybox up front
where V8 starts in a baseline tier; shipping precompiled code is the next
step for that number.

## What we'd tell the next person

- **On scriptc, "typed" is a property of the whole program, not a file.** A
  single write in an unrelated module changed the speed of every method call.
  Find the cliffs with `xctrace` and deletion bisects, not with the coverage
  report's attribution.
- **Equal CPU, different wall time is a clue, not a coincidence.** Node and
  scriptc burned the same 22 billion cycles; Node spent some of them compiling
  on background threads, so scriptc was doing more of the actual work. That
  ruled out "slow waits" before any wait was measured.
- **The strict types paid for themselves outside scriptc.** The virtio bigint
  bug was real in every engine; only one of them checked.
- **Measure the cheap thing before building the clever thing.** Every theory
  about the last two seconds (codegen, timers, handoffs) was tested in minutes
  and wrong. The profile took one command once the right tool was found.

The five scriptc repros — the two dispatch triggers, the `fromEntries`
view, the `Number` adapter and the int32 remainder — live in
`scripts/native/scriptc/probes/wasmtime/` for the fork.
