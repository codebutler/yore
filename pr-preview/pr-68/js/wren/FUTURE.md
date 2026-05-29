# Wren — deferred work

A running list of things we explicitly chose not to do in the initial Wren
stdlib + Script Editor pass. Each one has a sketch of the right approach so
the next person doesn't have to re-derive it.

## Binary host values (`callBin`)

`Host.call(name, arg)` is C `char*` in and `char*` out — string-only. Anything
non-string round-trips through `Host.callJSON` (JSON-encoded strings on the
wire). That's free for primitives, structures, and small text. It's wasteful
for **large binary**: base64'ing a 5 MB image inflates ~33% on the wire and
costs an encode+decode on each side. For now VFS.read returns `Blob.text()`
only, so `image`/`music`/`movie` records are unreachable from scripts.

When this bites, add a second foreign next to `call`:

```c
EM_ASYNC_JS(void, host_call_bin, (int id, const char* name,
                                  const uint8_t* arg, int argLen,
                                  uint8_t** outBuf, int* outLen), { ... });
static void fn_call_bin(WrenVM* vm) { /* same shape as fn_call */ }
// bindForeign: isStatic && signature == "callBin(_,_)" → fn_call_bin
```

Wren side adds `foreign static callBin(name, bytes)` — args/return are
Wren `String`s (UTF-8 byte buffers; Wren has no Bytes type but its String
already passes arbitrary bytes when constructed via `String.fromBytes`).
Then `VFS.readBlob(path)` can return raw bytes without base64. Surgical
C change — does not disrupt the existing `call` path.

## Wren module loader (`import "name" for Class`)

The C shim does not register a `loadModuleFn`, so `import` statements fail.
That's why the stdlib gets pre-interpreted into the VM's "main" module: every
class shares one namespace and a user script that declares `class JSON` would
collide.

A proper loader is small: add a `WrenLoadModuleFn` that returns one of
the stdlib `.wren` files (lookup by name), plus a completion callback that
frees the source. Then `Runtime`/`VFS`/etc. can live in their own modules and
user scripts can `import "vfs" for VFS`. Worth doing once we have more than
a handful of stdlib modules — until then, the flat namespace is simpler.

## Libuv-style I/O (`io`, `os`, `scheduler`, `timer`)

wren-console ships `io` (File/Directory/Stat), `os` (Process/Platform),
`scheduler`, `timer` modules backed by libuv. None of that runs in our wasm
build (`FILESYSTEM=0`, no libuv, no libc runtime). We deliberately did NOT
port them — `VFS` already covers the file-shaped use cases via our async
VFS, and `Time.sleep` covers the timer case. If a future Wren program
demands a more wren-console-compatible API, the right move is to provide
wren-console-shaped Wren classes that *delegate* to our existing host
methods (`io.File.open(path)` → `VFS.read(path)`, etc.), not to pull in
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

`js/code-editor.js` exports the existing `wrenStreamParser` only as a nested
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
