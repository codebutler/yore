# wren-testie (conformance fixtures)

Source: https://github.com/joshgoebel/wren-testie — commit `ea0bc9b6c4696e8d777013c92ab4605e8b49c6e4` (v0.3.2), MIT (LICENSE).
Read-only provenance: nothing is ever sent upstream.

Nothing here is executed by the desktop. `sdk/wren/stdlib/testie/` is OUR
implementation of testie's public surface (same classes, same behaviour,
host-driven); these files are upstream's own tests, copied as fixtures so
`sdk/wren/runtime/testing/conformance.test.ts` can prove the two agree.

Edits to the fixtures: import specifiers rewritten from relative paths to
module names (`"../testie"` → `"wren-testie/testie"`). Nothing else.
`tests/tap_reporter.wren` (spawns `wrenc`) and `tests/index.wren` are left out.

`expected/<fixture>.json` is written by hand from upstream's source: each
test's path and status, the reporter call sequence, and for the TAP
fixtures the TAP text our reporter prints (no source excerpt or stack —
upstream's come from Wren Console's Mirror, which pc's VM has not).

## How each expected file was derived

- `expect.json`: the 9 `do.test` calls in `tests/expect.wren` (suite
  "Expect tests", no sections), every one asserts internally and passes.
  Reporter sequence follows `Testie.run()` in `testie.wren`: `start(n)`,
  then `success(name)` per test, then `done()`.
- `deepequals.test.json`: 13 `do.test` calls in `tests/deepequals.test.wren`
  under 5 `do.describe` sections. `run()` calls `section(name)` before each
  section's tests. All pass.
- `tap-success.spec.json`, `tap-skip.spec.json`: the two-test specs in
  `tests/tap_data/`; output follows `reporters/tap.wren`
  (`TAP version 13`, `1..N`, `ok N name`, ` # SKIP`), matching the
  expectations in upstream's `tests/tap_reporter.wren`.
- `tap-fail.spec.json`: failure message from `buildErrorMessage_` in
  `src/expect.wren` (colors stripped, as `TapReporter` calls
  `Expect.withoutColors`); TAP lines prefix the section name
  (`Success section: test 1`) and the diagnostic is printed as `# ` lines.
  Upstream appends a source excerpt (lines 10-14) and stack trace; ours
  prints `# at line 12` instead, since those need Mirror.
