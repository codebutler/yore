# I2: Wren compilation without running user code

Verdict: ship the helper and Scribe integration, using a deliberate compiler
error rather than the roadmap's uncalled-function wrapper. No vendor changes,
Wren fork, W0 runtime changes, or W1 dependency.

## Spike evidence

The experiments run the **real vendored wasm**, not a parser mock.
`sdk/wren/test-vm.ts` is copied unchanged from W0, PR #1003
(`origin/wrench-w0-wren-under-bun`, implementation commit `6ed4076d9`). The
existing `createVM` already works under Bun; the harness captures its output
and exact error callbacks. `bun test sdk/wren/compile-check.test.ts` reproduces
the failures and the chosen alternative.

| Experiment | Result |
| --- | --- |
| Plain statements inside uncalled `Fn.new` | Compile, no output |
| Class inside that function | Allowed, but changes name resolution |
| `var Answer = 42` then class getter referencing `Answer` | Raw succeeds; wrapper reports undefined `Answer` on wrapper line 4 |
| Class referring forward to a later module variable | Raw succeeds; wrapper reports undefined variable |
| Import inside wrapper | Compiles, import is not executed |
| Foreign declaration inside wrapper | Compiles, binding is not attempted |
| Source `}\nSystem.print("escaped")\nFn.new {` | Wrapper succeeds and **prints escaped** |
| Unterminated string / block comment in wrapper | Suffix becomes input; artificial final-line errors appear |
| Append newline + invalid byte `0x01` | Prevents execution, but `var a =` reports **only** the sentinel error: filtering it would hide the user's error |
| Prepend `break\n` | Guaranteed compile error; source keeps module scope; no user execution |

The build exports `wren_vm_new`, `wren_vm_interpret`, `wren_vm_free`, allocation
and Emscripten machinery, but no compile-only entry point. See
`vendor/wren/build.sh`, `wren_host.c`, and `SOURCE.md` (pinned Wren commit
`99d2f0b8fc2686134b32b18166e037639f7e9f2c`). The pinned upstream
[compiler](https://github.com/wren-lang/wren/blob/99d2f0b8fc2686134b32b18166e037639f7e9f2c/src/vm/wren_compiler.c)
sets the parser error flag for a module-scope `break`; compilation continues
but its result is discarded. The
[VM](https://github.com/wren-lang/wren/blob/99d2f0b8fc2686134b32b18166e037639f7e9f2c/src/vm/wren_vm.c)
returns a compile-error result before starting a fiber. Later user text cannot
turn this earlier statement into a loop body or clear the parser error flag.

Only the exact guard error on line 1 is removed. Every user error retains its
message and subtracts the prefix's line count. A user's own `break` remains an
error. A leading shebang is converted to an ordinary line comment, preserving
its line, because Wren recognizes `#!` only at byte zero. There is no suffix
that can contaminate an unterminated string or comment.

Tests compare errors against raw interpretation for incomplete expressions,
multiple errors, missing variables, duplicate declarations, interpolation,
CRLF, shebangs, and unterminated strings/nested comments. Valid programs cover
classes, imports, forward module references, closures and foreign declarations.
The infinite-loop and output/host-call probes finish without execution; worker
callbacks throw if output or a host call is attempted.

## Contract and ownership

```ts
checkWren(source: string): Promise<{ line: number; message: string }[]>
const checker = createWrenChecker(prelude?)
await checker.checkWren(source)
checker.cancel()  // rejects pending work; next check respawns
checker.dispose() // terminal
```

Lines are 1-based. `[]` means no live compile diagnostics, **not** guaranteed
runtime success. Infrastructure failures reject. `prelude` is a complete module
source or a lazy async loader; it supplies declarations, is validated separately,
and is never executed. Scribe passes its real stdlib loader, including the
synthesized app classes. Prelude diagnostics reject rather than being attributed
to the editor.

The one-shot function disposes its worker. Editors retain a checker per window:
wasm loads once, each request allocates/frees a fresh scratch VM. Even failed
compilation mutates module bookkeeping, so reusing that module is incorrect.
The worker imports only vendored glue and erased protocol types; it has no app
services, run VM, module state, host APIs, or shared ASYNCIFY stack. Responses
carry request IDs. Cancellation, worker death, undecodable messages, disposal,
and a five-second timeout reject pending work and terminate the worker.

Measured locally under Bun: the 65,537-number capacity probe took about 490 ms
in the checker (including cold worker startup), versus 518 ms in the raw VM.
Thus this work belongs off-thread regardless of ordinary scripts being fast.
The browser uses the production service-worker transpilation path for the
module worker, not W1's unmerged backend. The checker is spawned with
`createModuleWorker`: on GitHub Pages Chromium blocks a top-level module
worker script that `sw.js` reconstructed (`ERR_BLOCKED_BY_RESPONSE`), and the
helper's Blob shim is what actually starts. `bun test` and `dev-server.py`
have no service worker, so they take the direct `Worker` path.

## Limits

- Imports and foreign bindings are runtime operations. A nonexistent import or
  unbound foreign method can pass compilation and fail Run.
- The scratch module cannot see state left by previous Runs or REPL commands.
- Wren's error mode skips constant-pool bookkeeping and function finalization.
  The executable capacity test shows that 65,537 unique constants fail a normal
  compilation but pass the live check. Bytecode capacity limits are not fully
  preflighted. A future fork's true compile-only entry point should replace
  this workaround when available.
- The existing C-string source transport stops at NUL, just like Run.
- Wren's own recovery determines how many errors one pass can report.

## Scribe precedence

`createLiveDiagnostics` in `sdk/wren/diagnostics.ts` (shared by Scribe and Wrench) owns a revision counter and 350 ms
debounce. Edits immediately clear marks, invalidate older results, and cancel
any in-flight compile work. Run cancels the pending debounce/check and owns
marks for that source revision until the next edit. If the document changes
while a run is suspended, its eventual errors still print, but cannot mark the
new document. Disposal cancels timers and terminates the checker. The view
remains widget wiring through the existing `CodeEditor.diagnostics` setter.

Headless store tests cover debounce, out-of-order results, Run-versus-check
races in both directions, failure, and disposal.

## Verification (2026-09-20)

All four gates passed: lint, format:check, typecheck, and `bun test` (3,541
passing tests across 502 files). The focused helper/store suite has 60 tests.

The production-shaped `dev-server.py` browser run was checked against base
`c3e25ec82` on a separate reference server. Screenshots were captured and read:
all four toolbar buttons, the editor and line numbers, split divider, output,
REPL prompt and status bar remained present; the expected addition was the
error mark/gutter. Actual agent-browser keyboard input verified:

- `System.print("only on Run")` followed by `var broken =`: line 2 marked
  after the pause, no output.
- Typing `42` to finish the declaration: mark and lint gutter both removed
  (zero rendered elements of each).
- Valid `random` import plus a class getter using a module variable: no marks,
  silent before Run; Run printed the expected string and `42`.
- `null.missing` on Run: correct runtime mark remained after the debounce
  interval; the transcript named line 2.
- Final reload and repeat of syntax/fix/runtime checks: zero page errors.

R2 credentials were unavailable. Verification PNGs remain temporary local
artifacts and are not committed. The blog's SVG is an explanatory diagram,
not a PR screenshot.
