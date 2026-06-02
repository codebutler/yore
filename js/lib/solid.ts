// The "solid" specifier → the vendored Solid bundle. This thin re-export gives
// Solid ONE bare specifier across every realm: tsc + bun resolve "solid" here
// (tsconfig path), the browser import map points "solid" here, and the SES
// module map binds the host namespace to "solid" for app/chrome compartments.
// The raw /vendor path lives ONLY in this file; everything else imports "solid".
// Types come from the adjacent vendor/solid/solid.d.mts.
export * from "/vendor/solid/solid.mjs";
