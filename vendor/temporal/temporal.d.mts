// Type surface for the vendored Temporal bundle (/vendor/temporal/temporal.mjs).
// The bundled output ships `// @ts-nocheck` JS with no declarations, so a
// tsconfig `paths` entry maps the bundle specifier here and re-exports the
// polyfill's own bundled declarations. Mirrors vendor/temporal/entry.mjs: the
// `Temporal` namespace + the Date→Instant helper, but NOT the polyfill's
// patched `Intl` (compartments use the native intrinsic).
export { Temporal, toTemporalInstant } from "@js-temporal/polyfill";
