# Atlas: a street atlas on one CD

Status: draft design for review (2026-11-18), backed by a measurement spike.
It changes the TIGER disc layout described in
`docs/superpowers/specs/2026-11-11-atlas-directions-design.md` (called "the
Atlas design" below) and in `.claude/rules/disc-packages.md` § "TIGER disc
layout". It is a design, not a task plan. Each phase gets its own plan.

**Tags**, as in `2026-11-18-atlas-complete-the-years-design.md`: **[V: how]**
means measured or read first-hand for this document, and says how. **[U]**
means unverified (an estimate, an extrapolation, or a claim about a browser
the spike did not run). **[O]** marks the owner's direction, which is
binding.

## Intent

A national TIGER edition is 4.35 GB (1992), 4.49 GB (2000) and 5.93 GB
(2006) today [V: the Atlas design, § National builds]. The street atlases of
the period put the whole country on one CD-ROM, and they routed and found
addresses too. **[O] Each national year's disc should fit a 650 MB CD-ROM,
and keep every current feature:** drawing at all zooms, routing including
local streets, address search, Find (places and highways), and Compare/Play.

The North Star angle: in this timeline the street atlas never stopped
shipping on CD, and every year still fits on one. A visitor installs "1992"
and sees one disc of about 550 MB carrying every street in the country, with
directions and house numbers, at the size a 1995 atlas needed. That fact is
the confused delight. The map itself should look the same as it does today.

**[O] The approach:** store each road's geometry once, and draw from it,
simplifying on the fly as a CD-era atlas did. This replaces today's three
copies: the z0–14 MVT pyramid (`roads.pmtiles`), the routing tiles
(`local.bin`) and the graph's own lines (`graph-geom.bin`).

## Where the bytes go today

Today's parts and how each is encoded [V: `apps/atlas/tiger/format.ts`,
`scripts/atlas/build-tiger-edition.mjs`]:

| Part | Encoding | National 1992 | National 2006 |
|---|---|---|---|
| `roads.pmtiles` | tippecanoe MVT, z0–14, every zoom holds its own copy of each road it shows | 2,356 MB | 2,941 MB |
| `routing/local.bin` | one gzip(JSON `TileChain[]`) per 0.05° tile; a chain is repeated in every tile its bbox touches; names, identities and `cm` spelled out per chain | 1,271 MB | 2,026 MB |
| `address/<ss>.bin` | one gzip(JSON) block **per street core**, each with its own gzip header and directory row; each entry spells out all 13 fields | 377 MB | 801 MB |
| `routing/graph.bin` | raw typed arrays, uncompressed; member TLIDs as float64 | 243 MB | 87 MB |
| `routing/graph-geom.bin` | each graph edge's full line again (µdeg varints), uncompressed | 105 MB | 63 MB |
| places + highways | gzip JSON | 2.3 MB | 2.5 MB |

Roughly 85% of a disc is geometry stored three times, and the rest is mostly
JSON text inside gzip. Nothing about the data needs gigabytes.

## The spike (Phase A)

Throwaway scripts (in `$TMPDIR`, not committed) read the work directory of a
`--keep-work` build and encoded candidate layouts. Inputs: the merged bucket
records (every routable chain with names, ranges and µdeg points), the
drawing NDJSON (every A/P chain with its draw class, to find the drawn-only
ones), the address NDJSON, and the built `graph.bin`. Environment: Apple M1
Pro, macOS arm64, Bun 1.4.2, on a shared, loaded host. Compression is Node
`zlib` deflate-raw level 9 and the `zstd` CLI at `-19`.

Three builds, all `--max-zoom 14` as the national discs are:

| Build | Road chains | Points per chain | Today's disc (parts) |
|---|---|---|---|
| CT 1992 | 188,642 | 3.27 | 27.0 MB |
| CT 2006 | 197,557 | 3.32 | 28.0 MB |
| WY 2006 | 360,086 | 6.87 | 76.5 MB |

CT is dense and urban. WY is rural, with long roads drawn with many shape
points. National sits between them. A full scan of the 2006 source mirror
(every RT1 and RT2 record of 3,141 counties) gives **39.0 M road chains with
138.8 M shape points, 3.56 interior points per chain** [V: scan of
`~/Library/Caches/pc/tiger-sources/2006`]. CT has 1.32 and WY 4.87.

Note: the committed `test-fixtures/atlas-1992-ct.iso` is built at
`--max-zoom 12`, so its `roads.pmtiles` (6.1 MB) is about half of a z14
build's (11.9 MB). The comparisons below use z14 builds.

### Geometry: one store, by tile

Each chain is stored once, in a **home tile** (the 0.05° tile of its bbox's
south-west corner, the same rule today's address `tile` uses).

- **Columns, not records.** Inside a tile, nodes, end references, classes,
  point counts and shape deltas are separate streams. On WY at q=10 µdeg the
  geometry is 6.43 MB as columns and 6.94 MB interleaved; on CT, 1.30 MB
  against 1.62 MB [V].
- **Shared nodes.** A chain's two ends are references into the tile's node
  table: 0 for a new node (its coordinates follow as a delta from the last
  new node), otherwise a back-reference counted from the newest. Interior
  points are zigzag-varint deltas from the start node.
- **Spanning.** 5.1% of CT's chains and 14.5% of WY's have a bbox reaching
  past their home tile. The longest reaches 1 tile further on CT and 3 on WY.
  Today's every-touched-tile copying costs ×1.05 (CT) and ×1.17 (WY) [V].

Bytes for geometry alone (nodes, references, point counts, shape; no names,
classes or ranges), deflate per tile:

| Precision | CT 1992 | CT 2006 | WY 2006 |
|---|---|---|---|
| µdeg (lossless) | 1.61 MB, 8.5 B/chain | 1.75 MB | 8.51 MB, 23.6 B/chain |
| q = 5 µdeg | 1.41 MB | 1.51 MB | 7.09 MB |
| q = 10 µdeg | 1.30 MB | 1.39 MB | 6.43 MB |
| q = 20 µdeg | 1.18 MB, 6.2 B/chain | 1.26 MB | 5.70 MB, 15.9 B/chain |

**Quantizing and topology.** Node identity today is the exact µdeg pair. On
quantizing, distinct nodes that land on one point were counted:

| q | CT 1992 | CT 2006 | WY 2006 |
|---|---|---|---|
| 5 µdeg | 10 | 9 | 7 |
| 10 µdeg | 31 | 29 | 16 |
| 20 µdeg | 80 | 62 | 38 |
| 50 µdeg | 191 | 155 | 215 |

These are out of about 150,000 (CT) and 260,000 (WY) nodes [V]. The spike's
encoder keyed its node table by quantized coordinate, so it merged these
pairs, and readers will match nodes across tiles by coordinate and layer as
well. Every collision is therefore a false junction (the overpass leak
`topology.ts` exists to prevent), and the builder must nudge every one of
them apart, whether inside a tile or across tiles (see "Builder").

**Build-time generalization.** Douglas–Peucker at a fixed tolerance in
metres, before quantizing:

| | CT 1992 | CT 2006 | WY 2006 | Route length change |
|---|---|---|---|---|
| none, q=10 (two blocks, with class) | 1.37 MB | 1.45 MB | 6.65 MB | — |
| DP 2 m, q=20 | 1.17 MB | 1.22 MB | 5.59 MB | 0.004–0.008% |
| DP 4 m, q=20 | 1.11 MB | 1.16 MB | 5.38 MB | 0.02–0.04% |
| DP 8 m, q=20 (one block) | 1.01 MB | 1.05 MB | 4.65 MB | — |

These are measured [V]. A DP of 1 m removes 12–18% of the points, almost
none of whose bytes survive quantizing anyway. The map's deepest zoom is
`view.scale` 60,000 px per degree (`map-canvas.ts` `zoomAt`), about 1.85 m a
pixel. So **2 m is about one pixel at the deepest zoom, 4 m about two**, and
at z14 (about 7 m a pixel at 40°N) both are invisible. q=20 µdeg moves a
point at most 1.1 m.

**Chord test** (is shape needed at low street zooms?). Among chains with
shape points, those whose shape strays more than one pixel from the straight
line between their ends: CT 3,674 of 64,832 at z10, 12,160 at z11 and 25,166
at z12. WY: 47,998 of 250,147 at z10 [V]. So z10 needs the shape. Drawing
skeletons only at z10–11 would visibly straighten 6% (CT) to 19% (WY) of the
curved roads. Shape and skeleton therefore share one block.

### Names

| Layout | CT 1992 | CT 2006 | WY 2006 |
|---|---|---|---|
| a string table per 0.05° tile | 0.62 MB | 0.66 MB | 0.66 MB |
| one global table (28,924 / 31,939 / 15,535 names) + ids | 0.29 + 0.13 MB | 0.31 + 0.14 MB | 0.29 + 0.08 MB |
| **a table per 0.5° bucket + ids** | **0.25 + 0.23 MB** | **0.27 + 0.25 MB** | **0.18 + 0.14 MB** |

[V]. A national global table would have to be loaded or sharded before any
tile could be read. The 0.5° bucket is already the unit the build works in
(`BUCKET_DEG`), and a routing window touches one to four buckets. The bucket
table wins on bytes and keeps reads local.

### Address index

Today's shard has one gzip block per street core: 15,356 blocks on CT 1992
and 17,730 on CT 2006, so headers and directory rows rival the data. 11–24%
of entries repeat another entry's range under an alternate name [V].

| Encoding | CT 1992 (290,624 entries) | CT 2006 (344,466) | WY 2006 (150,926) |
|---|---|---|---|
| today | 6.07 MB | 7.22 MB | 2.96 MB |
| A: postings with ranges, ~8 KB blocks, small dictionaries | 1.50 MB, 5.2 B/entry | 1.85 MB | 0.81 MB |
| B: postings without ranges (ranges stored on chains: +0.84 / +1.01 / +0.57 MB) | 0.71 MB | 0.92 MB | 0.33 MB |
| **A2: as A, one record per (chain, name variant) holding every range of both sides, zip/place "same as before" flags, core prefix-compressed** | **1.27 MB, 4.36 B/entry** | **1.56 MB, 4.54 B/entry** | **0.66 MB, 4.38 B/entry** |

[V]. A side can carry several ranges (RT6): 3,202 side groups on CT 1992,
10,070 on CT 2006 and 6,392 on WY 2006 have more than one [V], so A2 records
a range count per side when either side has more than one. B is no smaller
once the chains carry the ranges, and A2 lets a search match a house number
without reading any tile. No other feature reads
ranges: the status bar's nearest-road readout uses the built-in map
(`nearest.ts`) [V: grep of `apps/atlas` for range fields].

### Graph, and the graph's lines

| | CT 1992 | CT 2006 | WY 2006 |
|---|---|---|---|
| graph.bin today | 1.46 MB | 0.74 MB | 0.39 MB |
| graph.bin gzip | 0.45 MB | 0.23 MB | 0.12 MB |
| **compact**: nodes as q=10 delta varints, edges as varints, member chains as ordinals, deflate | **0.28 MB (18 B/edge)** | **0.14 MB (19 B/edge)** | **0.07 MB (24 B/edge)** |
| graph-geom.bin today | 0.51 MB | 0.28 MB | 0.29 MB |
| edge lines, DP 20 m, q=50, ends from the nodes | 0.048 MB | 0.028 MB | 0.036 MB |
| edge lines, DP 100 m, q=200 | 0.012 MB | 0.008 MB | 0.013 MB |

[V]. The two simplified line levels are the low-zoom map. The graph holds
every A1, A2 and A3 chain (plus ramps, ferries and numbered A4 streets),
which covers the classes drawn below z10 [V: `inGraph` and `inGraphChain` in
`apps/atlas/tiger/classes.ts`]. They are **not** a route's geometry.

`plan.ts` reads each graph edge on a route in full (`src.line(edge)`, one
`graph-geom.bin` slice per edge) and `materialize` builds the itinerary's
network from those lines [V: `plan.ts` lines 322–342]. Two things read the
itinerary's line: the overnight stops (`lineBetween`/`pointAt` in
`itinerary.ts`) and the drawn route and its hit-testing. State rows come from
each road's `state` (`stateSource: "roads"`), not from the line [V].

So the route must stay near-exact. The design stitches each graph edge's line
from its member chains in the store (see "Routing"). The measured fallback is
a per-edge line column at DP 4 m and q=20, which costs 0.126 MB on CT 1992,
0.069 MB on CT 2006 and 0.092 MB on WY 2006 (8.1–32 B per edge) [V].

Built
directly as overview levels from the graph edges, they come to: z4 (A1) 3,001
points, z6 (A1–A2) 10,934 points and z8 (A1–A3) 32,749 points on CT 1992, at
0.003, 0.02 and 0.08 MB [V].

### Compression codecs

The proposed geometry block (q=20, DP 4 m), whole state:

| | CT 1992 | CT 2006 | WY 2006 |
|---|---|---|---|
| deflate-raw | 1.10 MB | 1.15 MB | 5.33 MB |
| zstd -19 | 1.08 MB | 1.13 MB | 5.40 MB |
| zstd -19 + 64 KB trained dictionary | 0.99 MB | 1.04 MB | 4.89 MB |

[V]. Plain zstd is no better than deflate on blocks this small, and a trained
dictionary saves 8–10%. Browsers inflate deflate natively
(`DecompressionStream("deflate-raw")`); zstd needs a vendored decoder (a
decode-only wasm build of zstd, or a pure-JS decoder). Its size and speed in
the map worker were not measured [U].

### Decode speed

Store blocks at q=10, inflated with `DecompressionStream("deflate-raw")` as a
browser would and decoded to point arrays, median of five runs in Bun [V].
Browser timings were not measured [U].

| Selection | Tiles | Compressed | Points | Skeleton only | Skeleton + shape |
|---|---|---|---|---|---|
| CT's densest tile (2,139 chains) | 1 | 8 KiB | 4,604 | 0.2 ms | 0.4 ms |
| a z12 screen around it | 34 | 128 KiB | 65,132 | 2.2 ms | 4.0 ms |
| all of CT (about one dense z10 screen) | 619 | 1.3 MiB | 617,666 | 25 ms | 47 ms |
| all of WY | 10,270 | 6.4 MiB | 2.47 M | 166 ms | 460 ms |

Most of the time is spent creating one `DecompressionStream` per block
(about 40 µs each); the varint decode itself is a few ms. A z10 screen at
1,600 px is about 2.2° wide, roughly 1,100 tiles of 0.05°. That is a CT's
worth in a dense metro, under 50 ms, and far less in the country. **A
generalized street level for z10–11 is not needed**: an all-chains z10 level
at a one-pixel tolerance measured 1.22 MB on CT, as large as the full
geometry [V].

### Results per state, and national

Proposed layout (q=20, DP 4 m, deflate; names per bucket; address A2; compact
graph; two line levels):

| Part | CT 1992 today → proposed | CT 2006 | WY 2006 |
|---|---|---|---|
| geometry (pmtiles + local.bin + graph-geom) | 19.50 → 1.10 MB | 19.97 → 1.15 MB | 73.13 → 5.33 MB |
| names | (in the above) → 0.48 MB | → 0.52 MB | → 0.32 MB |
| address | 6.07 → 1.27 MB | 7.22 → 1.56 MB | 2.96 → 0.66 MB |
| graph | 1.46 → 0.28 MB | 0.74 → 0.14 MB | 0.39 → 0.07 MB |
| route and overview lines | (graph-geom) → 0.06 MB | → 0.04 MB | → 0.05 MB |
| places + highways | 0.02 → 0.02 MB | 0.02 → 0.02 MB | 0.02 → 0.02 MB |
| **total** | **27.05 → 3.21 MB (11.9%)** | **27.95 → 3.43 MB (12.3%)** | **76.50 → 6.45 MB (8.4%)** |

**National extrapolation** is by part, never by one ratio. Chain-count
scaling is known to miss: CT-scaled 1992 address predicts about 950 MB
against a real 377 MB.

- **Geometry** is fitted as *a* bytes per chain plus *b* bytes per interior
  point, from CT 2006 and WY 2006. At q=20 and DP 4 m with deflate, a = 2.46
  and b = 2.54. Applied to the 2006 scan (39.0 M chains, 3.56 interior points
  per chain), that gives 448 MB.
  - The same two-state fit applied to today's `local.bin` over-predicts its
    measured national size by 11% (2.26 GB predicted, 2.03 GB real). So
    2006 geometry is put at **400–450 MB** [U].
  - 1992 has no national scan; its mirror holds only CT. Today's national
    `local.bin` costs 43 B per chain in 1992 against 52 B in 2006, which
    suggests about 1.9 interior points per chain. Assuming anywhere from
    1.9 to 2006's density gives **215–330 MB** [U].
- **Names** run 0.9 (WY) to 2.6 (CT) B per chain. Nationally that is
  27–77 MB in 1992 and 35–103 MB in 2006 [U].
- **Address** is 4.36–4.54 B per entry, applied to the measured national
  entry counts (18.9 M in 1992, 42.9 M in 2006): 82–86 MB and 187–195 MB [U].
- **Graph** is 18–24 B per edge, applied to the measured national edge
  counts (2.98 M in 1992, 823 k in 2006): 54–71 MB and 15–20 MB [U].
- **Lines** are 3.9–17 B per edge: 12–51 MB and 4–14 MB [U].
- **Places, highways, directories and landmarks** come to about 5 MB [U].

| Edition | Geometry | Names | Address | Graph | Lines | Other | **Total** |
|---|---|---|---|---|---|---|---|
| 1992 (today 4,355 MB) | 215–330 | 27–77 | 82–86 | 54–71 | 12–51 | 5 | **395–620 MB** |
| 2000 (today 4,489 MB) | 230–355 | 29–83 | 162–168 | 13–16 | 3–11 | 5 | **440–640 MB** |
| 2006 (today 5,927 MB) | 400–450 | 35–103 | 187–195 | 15–20 | 4–14 | 5 | **645–790 MB** |

2000 is scaled from 1992's per-chain cost (31.97 M chains, 37.1 M entries,
671 k edges) [U].

These totals assume route lines are stitched from the store. With the
fallback DP 4 m line column instead, add 24–95 MB to 1992, 5–21 MB to 2000
and 7–26 MB to 2006 [U]. That takes the top of 1992's bracket to about
715 MB.

**Verdict.** 1992 fits a 650 MB CD across its whole bracket. 2000 fits, but
with almost no room at the top. 2006 straddles the line with deflate alone.
These levers bring it under, all measured on the states:

| Lever | Saves | Cost |
|---|---|---|
| zstd + trained dictionary on geometry, names and address | 8–10% (about 55–70 MB on 2006; measured on geometry only) | a vendored decoder [U] |
| DP 8 m instead of 4 m | 8–13% of geometry (about 30–60 MB) | about one pixel at z14, four at the deepest zoom |
| alternate-name address entries as "same ranges as" references | up to the 11–24% duplicate share (about 20–40 MB) [U: not encoded] | small; postings get one more kind |

With all three, 2006 lands around 540–620 MB [U]. The honest fallbacks are
an 80-minute (700 MB) CD-R, a size the era also shipped, or capping the
deepest zoom. **The later shapefile years (2007–2025) have denser shape** (the
MAF/TIGER accuracy program) **and more chains (Middlesex 2009 has 1.29×
2006's edges)**, so they will not fit 650 MB on this layout without
generalizing harder [U]. That is a decision for the complete-the-years
project, not this one.

## The chosen layout

New `FORMAT_VERSION` 3. `meta.json` says `format: "street"` (today
`"pmtiles"`). Every binary file still starts with a 4-byte magic and a u32
version, and is read by Blob range from the mounted ISO. Every block is
deflate-raw. Each file's header carries a **codec byte** (0 = deflate-raw),
so zstd can be added later without another format version.

```
/meta.json                  format "street", tiger { year, tileDeg 0.05, bucketDeg 0.5, q 20, … }
/streets.bin      "ATS1"    the street store: one geometry block and one names block per 0.5° bucket's tiles
/routing/graph.bin "ATG3"   the long-distance graph, compact and deflated, member chains as chain ids
/routing/lines.bin "ATN1"   graph-edge lines at two levels (20 m and 100 m), by 1° cell
/address/<ss>.bin "ATA3"    address postings, ~8 KB blocks, a directory of each block's first core
/places.json.gz             unchanged, plus `landmarks` (today's pmtiles "places" layer, RT7 points)
/find/highways.json.gz      unchanged
```

### streets.bin

- **Directory.** One entry per tile, in Hilbert order of (tx, ty) so a
  screen's tiles are a few contiguous runs. Each entry holds tx, ty, the
  geometry block's offset and length, and the tile's `reach` (how far its
  chains extend east and north, 0–3). It is delta-coded and deflated. About
  322,000 tiles nationally gives about 1–2 MB [U].
- **Bucket names block.** One per 0.5° bucket that has tiles: the bucket's
  name string table (`dirp|name|type|dirs`, sorted), its state list, and
  for each tile, each chain's name ids (primary, then alternates) and state
  index. The map never reads it unless it draws labels; routing reads it.
- **Tile geometry block**, columns:
  - `nodes`: new nodes' (dx, dy) in q=20 units from the last new node,
    starting at the tile origin;
  - `refs`: each chain's start and end, as 0 (new) or a back-reference;
  - `class`: a CFCC code per chain (a per-disc table in meta), plus each
    end's layer bit (2 bits; the layer bits and per-chain state index were
    not in the spike's blocks, estimated under 0.1 B per chain [U]);
  - `npts`, `pts`: interior point counts, and deltas from the start node.

  Chains are ordered by a Morton key of their start point, so consecutive
  references are close.
- **Visitors.** A chain whose bbox extends more than one tile past its home
  is listed by id in each tile it touches beyond that. Readers load a window
  plus one ring west and south, plus visitors. This replaces copying, which
  cost ×1.05–1.17.
- **Chain id** = (tile index in directory order, index in the tile). TLIDs
  are not stored by default. In the app, TLIDs are used only to splice graph
  edges to local chains, for dedupe, and in address hit ids [V: grep of
  `apps/atlas`], and chain ids do all three.
  - The complete-the-years project plans TLID diffs across releases, but
    from the source files at build time, not from a disc [V: that spec, §
    "tgrcd108"].
  - A later on-disc cross-year feature might want TLIDs [U]. The format
    keeps room for an optional TLID column, which measured 1.3–1.7 B per
    chain (0.25–0.60 MB a state) [V], about 40–65 MB nationally [U].
- **`cm` is computed, not stored.** Storing it costs 2.4 B per chain [V],
  about 90 MB nationally. Both the builder (for the graph's `edgeCm`) and
  the reader compute it from the stored quantized points, with one
  length function that uses only `+ − × ÷` and `Math.sqrt`, which IEEE 754
  rounds exactly. `cos(lat)` comes from a fixed polynomial, not `Math.cos`,
  whose results may differ between engines. The graph and the local tiles
  then cost a road identically on every engine, as `format.ts` requires
  today.

### graph.bin v3

The same `TigerGraph` after decoding: typed arrays built in the routing
worker.

- Nodes are sorted (lon, lat, layer), q=10 delta varints.
- Edges are (a, b − a, cm, road) varints.
- Members are chain-id deltas.
- `roads` is a JSON string table.
- The file is deflated as one stream, or in a few large blocks.

`graph-geom.bin` goes away. Its jobs move to `lines.bin` (drawing at low
zoom) and to the store, from which each route edge's exact line is stitched
(see "Routing").

### lines.bin

Each graph edge's line, Douglas–Peucker at 20 m (q=50) and at 100 m
(q=200). Edges are grouped by the 1° cell of their midpoint, with a
directory of cells and an edge → (cell, index) map, delta-coded. Uses:

- **Overview drawing**, z ≤ 9:
  - z4–5: A1 at 100 m;
  - z6–7: A1–A2 at 100 m;
  - z8–9: A1–A3 at 20 m.

  These are today's class minimum zooms (`ROAD_MINZOOM` P 4, S 6, A 8) [V].
- A quick preview of a long route while its edges' tiles are still being
  read. The itinerary and the final drawn line use the stitched exact line.

### address/<ss>.bin v3

- Blocks of about 8 KB of postings, sorted by core. Cores are
  prefix-compressed against the previous one, restarting at each block.
- A directory of each block's first core, so a lookup is a binary search
  and one or two block reads.
- A posting is one record per (chain, name variant):
  - the chain-id delta;
  - a flags byte (sides present, imputed per side, zip and place same as
    before, the two sides share a zip);
  - the variant id (dirp/type/dirs);
  - a range count per side, present only when a side has more than one
    range (RT6);
  - per range: from, to − from (each later range's from as a delta from the
    one before), the imputed flag, and the zip and place/cousub ids when not
    the same as before.
- Small per-shard dictionaries for zip, place|cousub and variant.

## What changes

### Builder (`scripts/atlas/tiger/`, `build-tiger-edition.mjs`)

- **tippecanoe leaves the TIGER build.** It was 1,621 s of the 3,112 s
  national 2006 build, and the reason a disc's sha256 depends on a pinned
  external tool [V: the Atlas design]. The store's bytes are our own,
  deterministic code. The terrain and hydro overlays keep tippecanoe and
  PMTiles; `tiled-source.ts` stays for them.
- The county pass files **every drawn road chain** into the buckets, not
  only routable ones. Drawn-only chains (309 on CT 1992, 9,638 on CT 2006,
  49,584 on WY 2006 [V]) carry their class and no names. The drawing NDJSON
  goes away.
- Each bucket, already merged and layered by `runBuckets`, emits:
  - its tiles' geometry blocks;
  - its names block;
  - its graph chains (by chain id);
  - its address postings, from the bucket holding each chain's home tile
    (the bbox's south-west corner, so always a bucket the chain touches).

  This replaces today's "the bucket holding the start" rule, so every
  output agrees on one home.
- **Quantization keeps topology.** After quantizing, the builder checks that
  no two distinct exact nodes of different chains share a point and layer
  (62–80 such pairs on CT at q=20 [V]). Where they do, it moves the later
  node (in TLID order) by one quantum, choosing the first free neighbour in
  a fixed order. A test asserts that the quantized node set has the exact
  node set's connectivity, and that no chain collapses to zero length
  unless its ends were one node.
- Douglas–Peucker keeps every chain's end nodes, and every point where the
  chain touches another chain's node (TIGER nodes its crossings, so such a
  point is already a node, never interior) [U: check in the build].
- `<iso>.json` reports the new parts (`streets`, `streetsNames`, `graph`,
  `lines`, `address`, `places`, `highways`), plus the quantization nudges
  and the visitor count.

### Map (`map-canvas.ts`, `map-worker.ts`, `data-source.ts`)

**Today**, MVT tiles are fetched and decoded on the page's thread
(`TiledSource` is created by `data-source.ts` and read by the `map-canvas.ts`
engine), and the engine projects every road point into `MapFrame` steps for
the painter worker [V: `tiled-source.ts`, `map-canvas.ts` around line 780].
The new source keeps that frame contract but moves the data work off the
page (`.claude/rules/workers.md`):

- A **street source worker** owns the disc's `streets.bin` and `lines.bin`
  Blobs (Blobs can be posted to a worker), the directories, and an LRU of
  decoded tiles: Int32 arrays of q-units by class.
- For each view the engine asks the worker for "the lines in this bbox at
  this zoom". The worker answers with transferable typed arrays, grouped by
  draw class, already simplified for that zoom. Below z10 it reads
  `lines.bin`; from z10 it reads `streets.bin`.
- **On-the-fly simplification:** per chain, a radial-distance pass then
  Douglas–Peucker at 0.5 px of the requested zoom. The result is cached per
  (tile, integer zoom). Ends are never moved, so lines still meet.
- **Reads are coalesced.** A screen's tiles are contiguous runs in Hilbert
  order, so a z10 screen of about 1,100 tiles is tens of Blob slices, not a
  thousand [U: measure on the mounted ISO].
- The drawing classes, widths and order stay exactly as today (`WMUL`; O
  under L under A under S under P), so the map looks the same.
- **Labels and shields:** the map draws no road names or shields today [V:
  `shields.ts` is used only by directions and the ribbon], and town labels
  come from the base map plus the landmark points. That does not change.
  The names now sit beside the geometry, so lettering streets at z15 and
  above, as a printed street atlas does, becomes a cheap later addition. It
  is out of scope here.
- **Play** steps the shown map through the installed editions and plans
  each one's route through the same pipeline [V: `play.ts` header], so it
  needs nothing beyond the new source and route reader. Each edition keeps
  its own worker cache, and the smaller blocks make switching years cheaper.
  The side-by-side Compare view was not read for this document; it is
  assumed to draw through the same map source [U].

A second step, after parity, may move projection itself into the painter
worker. It is not required to meet the size goal.

### Routing (`tiger/plan.ts`, `graph-router.ts`, `route-worker.ts`)

- `tileReader` becomes a store reader with the same `TileReader` interface:
  `tile(tx, ty)` returns `TileChain[]`, and `bytes(tx, ty)` returns the
  block length used by the tile budget. Each `TileChain` is built from:
  - the geometry block;
  - the bucket's names block: `topoInput` → `netRoadNaming` and
    `routeIdentities`, computed once per distinct name set per bucket and
    shared across chains, as `tileReader` already dedupes them;
  - `cm` from the shared length function;
  - the stored end layers.

  `tlid` becomes the chain id, a number, so `graph-router.ts`'s splicing by
  `tlid` is unchanged in kind.
- Windows load each tile's west and south neighbours and its visitors.
- `graph.bin` v3 decodes into the same `TigerGraph` arrays. The national
  1992 graph (2.98 M edges) decodes in one pass in the worker [U: time it;
  today's decode is a view over typed arrays].
- **A graph edge's line is stitched from the store.** `src.line(edge)`
  keeps its signature. It reads the home tiles of the edge's member chains
  (one cached read per tile) and joins their lines in order, reversing a
  chain where it runs against the edge, exactly as the spike rebuilt every
  edge's line from its members [V: spike]. `materialize` and the itinerary
  (overnight points via `lineBetween`, the drawn route, route hits) are
  unchanged.
  - Today a long route already costs one Blob slice per graph edge. A
    cross-country route crosses roughly 600–1,000 tiles, so the read count
    is of the same order [U: measure on a national disc].
  - If stitching is too slow, the measured fallback is a DP 4 m edge-line
    column (8–32 B per edge; see "Graph, and the graph's lines").

### Address search (`tiger/address.ts`, `address-search.ts`)

- `addressShardReader.lookup(core)` searches the block directory, inflates
  the block or blocks holding the core, and returns `AddressEntry`-shaped
  rows. `tile` and `tlid` become a chain id. Matching (`matchEntries`) is
  unchanged.
- Placing a hit reads only the chain's tile geometry block (one read).
- Hit ids become `addr:<chainId>:<side>:<number>`. They live only in the
  Find list and a stop's in-memory candidates. A saved trip keeps a stop's
  id, source, resolved point and edition, never a hit id [V: `trip-file.ts`,
  `stops.ts`], so nothing stored breaks.

### Find

`places.json.gz` and `find/highways.json.gz` are unchanged. The RT7
landmarks, today a pmtiles layer drawn from z7, move into `places.json.gz`
as `landmarks` (a few thousand points a state [U]), drawn from the same
zoom.

## Compatibility and migration

- **Recommendation: read both formats during the transition, then delete
  the old.** `meta.json`'s `format` picks the reader (`"pmtiles"` today,
  `"street"` new). Discs are channel packages, so a user with an old 1992
  disc keeps a working map until they accept the update the channel's
  `latest.json` flip offers.
- Once every published TIGER edition is republished and the CT fixtures are
  rebuilt, delete:
  - the TIGER pmtiles path;
  - `local.bin` and `graph-geom.bin`;
  - address v1.

  (`.claude/rules` "delete dead code".) `tiled-source.ts` stays for the
  terrain and hydro overlays.
- **Republish 1992, 2000 and 2006** with the new format, each built
  locally from the source mirror as Task 18 did. Publishing changes every
  user's install, so each year needs Eric's go-ahead at the time
  (`disc-packages.md`). The CD-size discs also cut R2 storage for the three
  from about 14.8 GB to about 2 GB [U]. With the complete-the-years RT years
  (1999, 2002, 2003 and 2005) as well, the seven RT-era discs come to about
  4 GB instead of about 35 GB [U].
- **New years ship only in the new format.** The RT years of the
  complete-the-years project should wait for Phase 3 of this one, rather
  than be built twice.
- The national build's peak memory should fall: there is no tippecanoe
  child (2.65 GB peak in 2006) and no JSON tile blocks. Measured in the
  4,500 MiB container (2026-11-20, `disc-packages.md`): it did not fall at
  first (1992 peaked at 9.2 GB in the graph build); after the graph build
  moved to typed arrays the cgroup's `anon` peaks were 2,889 MiB (1992),
  2,322 (2000) and 2,599 (2006).

## Test strategy

- **Codecs** (`bun test`, headless): round-trip each block kind. Check
  determinism (the same input in any county order gives the same bytes).
  Check that the quantization nudge preserves connectivity and that
  `chainCm` is identical when computed from the same input twice.
- **Pins**: `test-fixtures/tiger/pins/atlas-{1992,2000,2006}-ct.json` gain
  the new parts and sha256. The CT fixtures are rebuilt in the new format at
  full zoom. There is no `--max-zoom` any more, since the store has no
  zooms.
- **Routing oracle** (`scripts/atlas/tiger/build-oracle.mjs`): the bar is
  not loosened. Pairs within one tile must be identical to exhaustive
  search, and longer pairs within 1%, on the new data. Separately, compare
  each pair against **today's** format: the same chain sequence, or a
  length within 0.05% where quantizing turned a near-tie.
- **Address parity**: every query in the address-search tests, plus a
  sample of every core in CT, returns the same hits (street, side, number
  range, placed point within 2 m) on both formats.
- **Visual parity**, with agent-browser on both renderers (DOM and
  `?renderer=skia`, with SwiftShader on a GPU-less host):
  - Hartford and rural Wyoming at z4, 6, 8, 10, 12, 14 and the deepest
    zoom, against a reference render from a known-good rev;
  - checked with `png-diff` and eyeballed per CLAUDE.md;
  - Compare and Play on two editions.
- **Performance**: `scripts/atlas/bench-atlas.mjs` and the map's frame-clock
  record. A z10 pan over CT and over a dense metro must hold the current
  frame times, with tile work in the worker, not on the page.
- **Full national build** of each year before its publish request, with
  the part table measured against this document's bracket.

## Risks

- **The extrapolation is a bracket, not a measurement** [U]. 1992's
  national shape density is inferred, not scanned (only CT's 1992 archive
  is mirrored). The first national build in Phase 4 is where the 2006
  verdict is made.
- **2006 may need the levers.** If zstd is needed, a decoder must be
  vendored (`vendoring.md`) and measured in the worker.
- **Topology across tiles** rests on coordinate matching after
  quantization. The nudge rule and its test carry it. A missed collision
  would recreate the overpass leak `topology.ts` exists to prevent.
- **Length determinism across engines** depends on the polynomial
  `cos(lat)`. Without it, graph and local costs could differ by a
  centimetre between browsers.
- **Route stitching** reads a long route's member tiles. It is the same
  order of reads as today's per-edge `graph-geom.bin` slices [U], and the
  fallback line column costs up to 95 MB on 1992.
- **Range reads.** Hundreds of `Blob.slice` reads per z10 screen on a
  mounted ISO were not measured [U]. The Hilbert order and coalescing are
  the mitigation.
- **The look at z8–9**, drawn from 20 m graph lines rather than
  tippecanoe's per-zoom simplification, may differ in small ways. Visual
  parity decides.
- **The densest metros** (Manhattan, Los Angeles) have tiles denser than
  CT's 2,139 chains [U]. Block size and decode time grow with them.

## Roadmap

1. **Phase A (done): the spike.** Its numbers are above.
2. **Phase 1: format and builder.**
   - Write `format.ts` v3 codecs and the store writer and readers, with
     bun tests.
   - The builder writes the new parts beside the old for CT.
   - Gate the pins.

   No app change.
3. **Phase 2: routing and address on the new reader.**
   - The CT oracle, run against today's format as well.
   - Address parity.
   - Wyoming as the rural check.
4. **Phase 3: drawing from the store.**
   - The street-source worker, `lines.bin`, on-the-fly simplification and
     landmarks.
   - Visual parity on both renderers; Compare and Play.
   - The app reads both formats.
5. **Phase 4: national builds** of 1992, 2000 and 2006 in the new format,
   without tippecanoe.
   - Measure the parts.
   - For 2006, choose DP 4 m or 8 m, zstd or not, and alternate-name
     references, against 650 MB.
   - Measure peak memory in the CI-sized container.
6. **Phase 5: publish**, one year at a time, each with Eric's go-ahead.
   - Once all three are live, delete the old reader and the TIGER pmtiles
     path.
   - Build the new RT years directly in the new format.

## Open questions

1. **Is a 700 MB (80-minute) CD acceptable for 2006**, or must every year
   fit 650 MB? The answer decides whether zstd and DP 8 m are needed.
2. **DP 4 m or 2 m.** 4 m is about two pixels at the deepest zoom, and the
   difference is about 5% of the geometry.
3. **Should the deepest zoom be capped** near z16, where 4 m is under a
   pixel?
4. **Letter streets at z15 and above** now that names sit with the
   geometry? This is not required, and it is out of scope here.
5. **Stitch route lines from the store, or keep a DP 4 m line column?**
   Stitching keeps 1992 under 650 MB everywhere in its bracket; the column
   is simpler and costs 24–95 MB on 1992.
6. **For the shapefile years (2007+)**, use a harder generalization (CD-era
   atlases did generalize), or accept a second disc for those years?

## Rulings (2026-11-18)

Made by the controller so the work can proceed. Each can be changed later.

1. **Target stays 650 MB for every year.** The 2006 levers (zstd with a
   trained dictionary, DP 8 m, alternate-name references) are chosen in
   Phase 4, from the national build's measured parts, in that order of
   preference: alternate-name references first (no quality cost), then
   zstd, then DP 8 m.
2. **DP 4 m.**
3. **No zoom cap.** The deepest zoom stays where it is today.
4. **Street lettering is out of scope.** It is a later project.
5. **Stitch route lines from the store.** Phase 2 times it on CT and
   Wyoming. The line column is the fallback only if stitching misses the
   current directions timing.
6. **Shapefile years (2007+) are decided in their own phase**, from their
   own measurements.
