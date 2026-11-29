// apps/atlas/tiger/street-grid.ts
// The street store's fixed grid, as constants only: what the page checks a
// disc's meta.json against (editions.ts) without loading the store's reader
// and encoders (streets.ts, which re-exports these).

/** A tile's side, µdeg (`TILE_DEG`). */
export const STREET_TILE_MICRO = 50_000;
/** A bucket's side, in tiles (`BUCKET_DEG` / `TILE_DEG`). */
export const BUCKET_TILES = 10;
