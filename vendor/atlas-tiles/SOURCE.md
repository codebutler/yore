# vendor/atlas-tiles

Bundle for the Atlas vintage-edition **tiled** renderer: read PMTiles archives
(range-read from the mounted disc blob) and decode their Mapbox Vector Tiles.
Consumed by `js/apps/atlas/tiled-source.js`.

## Packages

| package | version | license |
| --- | --- | --- |
| `pmtiles` | 3.2.1 | BSD-3-Clause |
| `@mapbox/vector-tile` | 2.0.3 | BSD-3-Clause |
| `pbf` | 4.0.1 | BSD-3-Clause |

Exports (`entry.mjs`): `PMTiles`, `VectorTile`, `Pbf`.

## Build

Bundled with `bun build entry.mjs --target=browser --format=esm` →
`atlas-tiles.mjs` (`// @ts-nocheck` prepended; `tsNoCheck: true` in `build.json`).
Normally produced by `vendor/build.sh atlas-tiles` (orchestrator: one
`bun install` from `vendor/package.json`, then `bun build`). The checked-in
`atlas-tiles.mjs` is the build output — do not hand-edit; re-run the build.
