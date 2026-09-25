// Headless-testable twin of sw.js's .ts/.tsx transform options.
//
// sw.js inlines these same options because a SW module importing this .ts file
// would itself be a .ts the SW must transpile to bootstrap — a chicken/egg. So
// the canonical options live here (unit-tested under `bun test`, which reads
// .ts natively) and the SW carries a hand-synced copy. The "MUST stay in sync"
// comment pair (here + sw.js) is the contract: change one, change both.

import { transform } from "../../vendor/sucrase/sucrase.mjs";

const TS_RE = /\.tsx?(\?|$)/;

export function isTranspileTarget(pathname: string): boolean {
  return TS_RE.test(pathname);
}

export function transpileSource(src: string, pathname: string): string {
  const out = transform(src, {
    transforms: pathname.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"],
    jsxRuntime: "automatic",
    jsxImportSource: "/js/ui",
    // production:true → stable `jsx`/`jsxs` automatic runtime (jsx-runtime).
    // production:false would emit `jsxDEV` from jsx-dev-runtime, which this
    // project does not ship. Keep in sync with sw.js.
    production: true,
    filePath: pathname,
    sourceMapOptions: { compiledFilename: pathname },
  });
  return out.code;
}
