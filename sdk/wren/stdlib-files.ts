// The Wren stdlib's hand-written files, as repo-relative paths (the site
// serves the repo root, so they are also site-relative URLs). A leaf (no
// imports), so Help can list them without loading the stdlib's host
// bindings.

/** Bootstrap files, in load order: pure-Wren plumbing compiled into every
 *  stdlib VM's "main" module (JSON_, Ensure, Error, Runtime, Droplet,
 *  TestieHost_). */
export const STDLIB_FILES = [
  "sdk/wren/stdlib/json-parser.wren",
  "sdk/wren/stdlib/ensure.wren",
  "sdk/wren/stdlib/runtime.wren",
  "sdk/wren/stdlib/droplet.wren",
  "sdk/wren/stdlib/testing-host.wren",
] as const;

/** Hand-written Wren library modules a program imports, by module name →
 *  file. Named after the file's path, like a generated module
 *  (sdk/wren/gen/module-path.ts): `sdk/std/json.wren` is "std/json". The
 *  wren-testie modules are the exception: they keep upstream's names, so a
 *  wren-testie test file's imports work as written. */
export const STDLIB_MODULE_FILES: Readonly<Record<string, string>> = {
  "std/json": "sdk/std/json.wren",
  "std/mirror": "sdk/std/mirror.wren",
  "std/signal": "sdk/std/signal.wren",
  "lib/store": "sdk/lib/store.wren",
  "lib/share": "sdk/lib/share.wren",
  "wren/stdlib/folder-action": "sdk/wren/stdlib/folder-action.wren",
  "wren-testie/testie": "sdk/wren/stdlib/testie/testie.wren",
  "wren-testie/src/expect": "sdk/wren/stdlib/testie/expect.wren",
  "wren-testie/vendor/colors": "sdk/wren/stdlib/testie/colors.wren",
  "wren-testie/reporters/tap": "sdk/wren/stdlib/testie/tap.wren",
};
