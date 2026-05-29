// Type-side companion for csstree.mjs. Bundled .mjs ships
// // @ts-nocheck. We declare the surface as `any` here rather than
// re-exporting from "css-tree" — the package's own .js source has
// patterns tsc's checkJs trips on (globals, missing exports), and
// pulling them into the typecheck graph fails noisily without buying
// us much (we use parse/walk/lexer/generate which have well-known
// shapes already).

export const parse: any;
export const walk: any;
export const lexer: any;
export const generate: any;
export const fromPlainObject: any;
export const toPlainObject: any;
