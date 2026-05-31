import { transform } from "/vendor/sucrase/sucrase.mjs";

const TS_RE = /\.tsx?(\?|$)/;

export function isTranspileTarget(pathname: string): boolean {
  return TS_RE.test(pathname);
}

export function transpileSource(src: string, pathname: string): string {
  const out = transform(src, {
    transforms: pathname.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"],
    jsxRuntime: "automatic",
    jsxImportSource: "/js/lib/pc-ui",
    // production:true → stable `jsx`/`jsxs` automatic runtime (jsx-runtime),
    // which Task 8's jsx-runtime.ts re-exports. production:false would emit
    // `jsxDEV` from jsx-dev-runtime, which Phase 0 doesn't ship.
    production: true,
    filePath: pathname,
    sourceMapOptions: { compiledFilename: pathname },
  });
  return out.code;
}
