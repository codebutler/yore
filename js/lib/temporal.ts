// The "temporal" specifier → the vendored Temporal bundle. This thin re-export
// gives Temporal ONE bare specifier across every realm: tsc + bun resolve
// "temporal" here (tsconfig path), the browser import map points "temporal"
// here, and the SES module map binds the host namespace for app/chrome
// compartments. The raw /vendor path lives ONLY in this file; everything else
// imports "temporal". Types come from the adjacent vendor/temporal/temporal.d.mts.
export * from "/vendor/temporal/temporal.mjs";
