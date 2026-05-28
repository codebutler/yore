// Type-side companion for van.mjs. The bundled .mjs ships `// @ts-nocheck`
// (build.json: tsNoCheck), so its exports default to `any`. tsc auto-
// discovers this sibling .d.ts when our app code imports the .mjs, so
// `van.tags.div(...)` resolves to HTMLDivElement, etc., from the upstream
// HTMLElementTagNameMap-keyed Tags type.
//
// We re-export from "vanjs-core" / "vanjs-ext" — the actual JS lives in
// the bundled .mjs at runtime; tsc just needs the .d.ts files. Those are
// pulled in transitively via vendor/node_modules during `vendor/build.sh`
// or by listing them as devDependencies at the repo root.

export { default as van } from "vanjs-core";
export * as vanX from "vanjs-ext";
