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
    // `jsxDEV` from jsx-dev-runtime, which this project does not ship.
    production: true,
    filePath: pathname,
    sourceMapOptions: { compiledFilename: pathname },
  });
  return out.code;
}

// CommonJS transpile for SES Compartment evaluation. The Compartment evaluates
// a program (not a browser ESM import — this SES build ships no ModuleSource),
// so app source must use `require(...)`/`exports`, where the sandbox-host
// supplies a `require` resolving `pc-ui` / `pc-os/*` / the jsx-runtime to the
// host module map. The extra "imports" transform rewrites ESM import/export
// into require/exports.
export function transpileToCjs(src: string, pathname: string): string {
  const out = transform(src, {
    transforms: pathname.endsWith(".tsx")
      ? ["typescript", "jsx", "imports"]
      : ["typescript", "imports"],
    jsxRuntime: "automatic",
    jsxImportSource: "/js/lib/pc-ui",
    production: true,
    filePath: pathname,
  });
  return out.code;
}
