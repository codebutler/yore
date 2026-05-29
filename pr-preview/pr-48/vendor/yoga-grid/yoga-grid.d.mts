// Type-side companion for yoga-grid.mjs. Bundled .mjs ships
// // @ts-nocheck, so without this sibling .d.ts the exports default to
// `any`. Pulls types from yoga-layout — the grid-extended fork's API
// is a superset, but yoga-layout's typings cover the flex side cleanly.

declare const Yoga: any;
export default Yoga;
