// Temporal surface for pc-ui-dom apps + chrome. The vendored polyfill ships a
// patched `Intl` alongside `Temporal`; compartments already receive the native
// `Intl` intrinsic, so this re-export deliberately OMITS the polyfill's `Intl`
// and exposes only the Temporal API + the Date→Instant helper.
export { Temporal, toTemporalInstant } from "@js-temporal/polyfill";
