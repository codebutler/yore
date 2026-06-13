// Programmatic Bun.build for y-codemirror.next. vendor/build.sh runs this
// (instead of its default `bun build` CLI) whenever a subdir ships a build.mjs.
//
// Why custom: y-codemirror.next must NOT inline its own copy of yjs /
// @codemirror/state / @codemirror/view — those are singletons shared with the
// editor (vendor/codemirror) and the collab transport (vendor/yjs). We keep the
// three external and rewrite their bare specifiers to the sibling bundles. The
// `externalAlias` map lives in build.json (declarative). Everything else
// (lib0/*, the y-codemirror source itself) is inlined. build.sh's post-steps
// (@ts-nocheck, expects verifier, SOURCE.md/LICENSE) then run on the output.

import { readFileSync } from "node:fs";

const cfg = JSON.parse(readFileSync(new URL("./build.json", import.meta.url), "utf8"));
const alias = cfg.externalAlias || {};
const keys = Object.keys(alias);

const aliasPlugin = {
  name: "external-alias",
  setup(build) {
    const filter = new RegExp(
      "^(" + keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")$",
    );
    // Two-step externalize-then-rewrite: bun honors `external: true` only when
    // a `path` is also returned (without it bun falls back to default resolution
    // and inlines the dep, defeating the whole point). It keeps the ORIGINAL
    // bare specifier in the emitted import even when we hand it a different
    // path, so we pass the same bare specifier back here just to mark external,
    // and the redirect to the sibling vendor bundle happens as a post-build
    // pass over the output text (below).
    build.onResolve({ filter }, (args) => ({ path: args.path, external: true }));
  },
};

const result = await Bun.build({
  entrypoints: [new URL("./entry.mjs", import.meta.url).pathname],
  target: "browser",
  format: "esm",
  minify: { whitespace: true, identifiers: false, syntax: false },
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [aliasPlugin],
});

if (!result.success) {
  for (const l of result.logs) console.error(l);
  throw new Error("[y-codemirror] build failed");
}

let text = await result.outputs[0].text();

// Rewrite the externalized bare specifiers to their sibling-bundle relative
// paths. This is the targeted, OWNED rewrite the build sh "don't sed minified
// output" rule was about NOT doing for upstream behavioral patches — but here
// it's just plumbing for our own externalization, with an exact known-key set.
for (const [bare, rel] of Object.entries(alias)) {
  const re = new RegExp(
    '(["\'])' + bare.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\1",
    "g",
  );
  text = text.replace(re, (_m, q) => q + rel + q);
}

// Self-containment guard: every remaining import MUST be a relative sibling
// bundle (./ or ../). A leftover bare specifier means a singleton leaked a
// second copy (or lib0 got externalized by mistake) — fail loudly.
const specs = [];
const reFrom = /(?:^|[};\s])(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/g;
const reBare = /(?:^|[};\s])import\s*["']([^"']+)["']/g;
let m;
while ((m = reFrom.exec(text))) specs.push(m[1]);
while ((m = reBare.exec(text))) specs.push(m[1]);
const bare = [...new Set(specs.filter((s) => !s.startsWith(".")))];
if (bare.length) {
  throw new Error("[y-codemirror] bare specifiers leaked into bundle: " + bare.join(", "));
}

await Bun.write(new URL("./y-codemirror.mjs", import.meta.url).pathname, text);
console.log("[y-codemirror] wrote y-codemirror.mjs (" + text.length + " bytes)");
