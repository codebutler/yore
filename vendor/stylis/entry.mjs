// Re-export surface for sdk/gui/style-rule.ts — the toolkit's CSS emitter.
// Only the core pipeline is used: compile a raw CSS source string (with
// literal `&` nesting) into an AST, run it through the prefixer + stringify
// middleware, and serialize back to flat CSS text. No stylis plugins beyond
// the built-in prefixer/rulesheet are pulled in. Built into
// vendor/stylis/stylis.mjs by vendor/build.sh.

export { compile, serialize, stringify, middleware, prefixer } from "stylis";
