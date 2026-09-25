# Wren — deferred work

A running list of things we explicitly chose not to do in the initial Wren
stdlib + Script Editor pass. Each one has a sketch of the right approach so
the next person doesn't have to re-derive it.

## Binary host values (`callBin`) — SHIPPED

`Host.callBin(name, bytes)` exists now (issue #65): a second foreign next to
`call` in `vendor/wren/wren_host.c` (`host_call_bin` / `fn_call_bin`), routed
to a separate JS `binMethods` table (`createVM({ binMethods })`) whose
handlers exchange `Uint8Array`s. Args/return are Wren `String`s used as raw
length-counted byte buffers — no base64, no UTF-8 transcode. The stdlib ships
`Files.readBlob(path)` / `Files.writeBin(path, bytes)` on top.

Still deferred: binary **verb** args/results (`Paint.exportPng`,
`Music.getRaw`, `Camera.snapshot`). `Apps.tell` is JSON-only; a binary verb
channel would route the dictionary's `tell` through `callBin` with a small
header convention (the `writeBin` wire format — JSON header + `\n` + bytes —
is the template). Add it when the first binary verb lands.

## Wren module loader (`import "name" for Class`)

The C shim does not register a `loadModuleFn`, so `import` statements fail.
That's why the stdlib gets pre-interpreted into the VM's "main" module: every
class shares one namespace and a user script that declares `class JSON` would
collide.

A proper loader is small: add a `WrenLoadModuleFn` that returns one of
the stdlib `.wren` files (lookup by name), plus a completion callback that
frees the source. Then `Runtime`/`Files`/etc. can live in their own modules and
user scripts can `import "system/files" for Files`. Worth doing once we have more than
a handful of stdlib modules — until then, the flat namespace is simpler.

## Libuv-style I/O (`io`, `os`, `scheduler`, `timer`)

wren-console ships `io` (File/Directory/Stat), `os` (Process/Platform),
`scheduler`, `timer` modules backed by libuv. None of that runs in our wasm
build (`FILESYSTEM=0`, no libuv, no libc runtime). We deliberately did NOT
port them — `Files` already covers the file-shaped use cases via our async
VFS, and `Time.sleep` covers the timer case. If a future Wren program
demands a more wren-console-compatible API, the right move is to provide
wren-console-shaped Wren classes that _delegate_ to our existing host
methods (`io.File.open(path)` → `Files.read(path)`, etc.), not to pull in
libuv. Skip the C entirely.

## Net.fetch

Deliberately omitted from v1 — exposing `fetch()` to user scripts inside a
sandboxed Script Editor has real implications (CORS, mixed content, exfil
of any cookie an authenticated user has on the served origin). The right
shape is probably an allowlist or a permission prompt the first time a
script tries to fetch a new origin. Hold until there's a concrete script
that needs it; design the permission UX then.

## Strings module

wren-console's `Strings.upcase` / `downcase` / `globMatch` ship as C foreigns
(utf8.h + Tcl glob match). The upcase/downcase part is one `String#toUpperCase`
away in JS land — easy to add as `strings.upcase` / `strings.downcase` host
methods. globMatch is a small pure-Wren parser if we want it. Added only when
a script asks for it.

## Mirror (reflection)

wren-console's `Mirror` module reaches into Wren internals via C foreigns
(ObjFiber inspection, ClassMirror, etc.) — not portable to our generic
`Host.call` bridge. Wren-side reflection in the embedder model is limited
to what's reachable via `is`, `.toString`, and `Object.same`. If we ever
want full fiber/class introspection we'd need C-side foreigns; not worth it
until something concrete depends on it.

## Wren-as-language in CodeMirror

`sdk/platform/code-editor-vendor.ts` exports the existing `wrenStreamParser` only as a nested
parser inside `<?wren ?>` regions of markdown/html. Script Editor uses the
same parser top-level via `language: "wren"`. The parser is StreamLanguage
(tokenizer-only, no AST) — fine for highlighting, won't support things like
parser-driven indentation, structural folding, or smart bracket matching
beyond the regex. A real lezer grammar would unlock those; not worth it
until a user complains about indent.

## REPL polish

The Script Editor REPL ships with the basics: multi-line input detection
(unbalanced braces/parens), auto-print of bare expressions, ↑/↓ history,
prompt-line. Deferred:

- **Double-print of side-effect-then-return expressions.** Wren's
  `System.print(s)` returns `s`, and a method whose last expression is
  `System.print(...)` therefore returns the printed value too. So
  `Greeter.hello("x")` prints `Hello, x!` from inside the method AND
  again as the REPL's auto-print of the return value. Possible fixes:
  (a) suppress auto-print if the expression's stdout grew during the
  interpret (track byte-count before/after), or (b) detect "trailing
  call expression that names a known printer" — both heuristics with
  rough edges. Lowest-cost user fix today: drop the result with
  `var _ = Greeter.hello("x")`.
- **Syntax-highlighted REPL input.** The input is a plain `<input>` today.
  Swapping to a one-line CodeMirror would give wren tokens in the prompt.
- **Tab completion.** Wren has no built-in introspection so this is hard;
  could ship a keyword/builtins list as a v1 if a user asks.
- **Per-prompt timing.** REPL doesn't show how long each interpret took;
  easy to add a `[12ms]` annotation if useful.

## Stdlib unit tests

Each stdlib `.wren` file is currently exercised only by the Script Editor
itself. A `bun test` suite would import `loadStdlibSource` + a stub host
methods table, spin up a VM, and assert on `interpret` results / `write`
output. Worth doing once the stdlib stops moving.
