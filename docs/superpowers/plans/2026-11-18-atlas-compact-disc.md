# Atlas compact ("CD-size") TIGER disc Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a second TIGER disc format, `"street"`, that stores each road's geometry once (`streets.bin`), with a compact graph, graph-edge overview lines and compact address postings. The builder writes it without tippecanoe, and Atlas draws, routes, finds addresses, and runs Compare/Play on it as well as on today's `"pmtiles"` discs.

**Architecture:** New pure codec modules sit beside `apps/atlas/tiger/format.ts` and import cleanly under `bun test`. A new street bucket pass in `scripts/atlas/tiger/` runs one quantize → Douglas–Peucker → nudge stage on every chain. Every output (store, graph, lines, address) is cut from those same points, so graph nodes and local chains meet exactly. In the app, `meta.json`'s `format` picks the reader:
- routing and address search keep today's `TileReader`/`AddressShard` contracts over the new store;
- drawing moves into a new module worker (`street-worker.ts`) that answers each view with transferable `Int32Array` road batches, which the existing `map-canvas.ts` frame pipeline strokes with today's classes, widths and order.

**Tech Stack:** TypeScript (strict, `.ts` imports with extensions), Bun tests, `DecompressionStream("deflate-raw")` in readers, `node:zlib` `deflateRawSync` level 9 in the builder, module workers, agent-browser for visual checks.

**Spec:** `docs/superpowers/specs/2026-11-18-atlas-compact-disc-design.md` (binding, including "Rulings (2026-11-18)"). Executors read the spec's "The chosen layout", "What changes" and "Test strategy" sections alongside their task.

## Global Constraints

- Target: every national year's disc fits a 650 MB CD-ROM, taken as **681,574,400 bytes** (650 MiB). The 2006 levers are chosen in Phase 4, in this order: alternate-name references, then zstd with a trained dictionary, then DP 8 m (ruling 1). **This plan implements none of them.**
- Store precision **q = 20 µdeg**; Douglas–Peucker **4 m** before quantizing (ruling 2); tiles **0.05°** (`TILE_DEG`); buckets **0.5°** (`BUCKET_DEG`).
- `lines.bin` levels: **DP 20 m at q = 50** and **DP 100 m at q = 200**. Graph nodes are **q = 10** delta varints.
- Address blocks hold about **8 KB** of encoded postings.
- Every block is deflate-raw. Every v3 file header carries a **codec byte, 0 = deflate-raw**. Magics: `streets.bin` **"ATS1"**, `routing/graph.bin` v3 **"ATG3"**, `routing/lines.bin` **"ATN1"**, `address/<ss>.bin` v3 **"ATA3"**; version **3**.
- `meta.json` says `format: "street"`. Today's discs say `"pmtiles"` and keep working unchanged until Phase 5.
- **No zoom cap** (ruling 3): `view.scale` keeps its 60,000 maximum.
- Drawing is unchanged in look:
  - `WMUL` `{ O: 0.5, L: 0.65, A: 0.9, _: 1, S: 1.4, P: 2 }`;
  - stroke order O, L, A, _, S, P;
  - class minimum zooms P 4, S 6, A 8, L 10, O 11; landmarks from z 7;
  - overview below z10: z4–5 P at 100 m; z6–7 P+S at 100 m; z8–9 P+S+A at 20 m. From z10 the store is drawn.
- On-the-fly simplification: a radial-distance pass, then DP at **0.5 px** of the requested integer zoom. Ends never move. Results are cached per (tile, integer zoom).
- **Street lettering is out of scope** (ruling 4). **Route lines are stitched from the store** (ruling 5). The DP 4 m line column is only a measured fallback.
- The street build runs **no tippecanoe**. The terrain and hydro overlays keep PMTiles and `apps/atlas/tiled-source.ts`.
- Expensive work runs in workers (`.claude/rules/workers.md`): map tile decode and simplification run in the street worker, routing runs in the existing route worker. The page only projects.
- Codec and reader modules must import headless: no DOM, no `node:` imports, no storage at module load. Encoders take a `Deflate` function argument, as `format.ts` takes `Gzip`.
- Routing oracle bar is not loosened:
  - every Middlesex leg fits the budget and routes identically to exhaustive search;
  - against today's format, each pair has the same TLID sequence, or a length within **0.05%**.
- Address parity: same street, side, number range and ZIP; placed point within **6 m** (Conflict 4).
- Process rules:
  - stage files by explicit path, never `git add -A`;
  - targeted `bun test <file>` only (no full local suite);
  - run `bun run lint && bun run format:check && bun run typecheck` before each commit that touches `.ts`;
  - verify in a browser with agent-browser only, with URLs carrying `?user=Tester&saver=0&welcome=0`;
  - nothing in this plan uploads to R2 or publishes a disc.

## Spec conflicts ruled on (by the plan author)

1. **Routing oracle path.** The spec names `scripts/atlas/tiger/build-oracle.mjs`, but that is the Census *source* oracle. The routing oracle is `scripts/atlas/tiger/oracle.ts`, run by `oracle.test.ts` and `oracle-iso.ts`. The plan uses those.
2. **Old discs, pins and fixture stay.**
   - `build-tiger-edition.mjs` gains `--format street|pmtiles`, default `street`. The tippecanoe pin check and `--max-zoom` apply to `pmtiles` only.
   - `test-fixtures/atlas-1992-ct.iso` and `test-fixtures/tiger/pins/atlas-<year>-ct.json` are untouched. Five tests, `bench-atlas.mjs` and `e2e.yml` read them, and the app must keep reading that format.
   - Street-format siblings are added: `test-fixtures/atlas-1992-ct-street.iso` (+ `.json`) and `test-fixtures/tiger/pins/atlas-<year>-ct-street.json`. Phase 5 replaces the old ones.
3. **The class table carries the effective class.** `drawClass` takes the routing class that `effectiveClass(cfcc, route)` derives from names, and the drawing worker never reads names. So meta's per-disc table is `classes: [cfcc, TigerClass | null][]`, not CFCC alone. `null` marks a drawn-only chain.
4. **The address placement bar is 6 m, not 2 m.** DP at 4 m moves a line up to 4 m. A cell-centre q = 20 point moves up to 10 µdeg per axis, about 1.6 m on the diagonal. Under 2 m is not reachable in general; 6 m is the honest bound.
5. **Quantization is cell-centre.** A point stores `floor(µdeg / 20)` and decodes as `cell × 20 + 10`, so it moves at most 10 µdeg per axis, as the spec's "at most 1.1 m" implies. 50,000 and 500,000 µdeg are multiples of 20, so cells nest inside tiles and buckets. A collision is therefore always inside one tile, and a nudge only moves to a free cell of the same tile. This is the seam rule for nudges.
6. **Douglas–Peucker keeps only end points.** Keeping other chains' node points would make a spanning chain's points depend on which bucket computed them. TIGER nodes its crossings, so the build *counts* interior points that equal another chain's node (`interiorNodePoints`). The CT test asserts 0, and Phase 4 reports the national count.
7. **Chain ids.**
   - `chainId = tileIndex × 65,536 + indexInTile`. The tile index is the directory (Hilbert) order, known after the street pass's first sweep.
   - A tile with ≥ 65,536 chains fails the build, naming it. `trimLeg`'s `2 × tlid + dir` stays below 2^53.
   - Visitors are spooled as (visited tile, home tile, TLID) and resolved after the last bucket.
8. **Graph member orientation is stored.** A member is `zigzag(Δ chain id) × 2 + reversed`, so a loop chain stitches in the right direction. The spec stores bare deltas.
9. **`lines.bin` is self-contained.** It stores each line's end points (not borrowed from graph nodes) and a draw-class byte per edge, so the street worker never opens `graph.bin`.
10. **Route budget.** `ROUTE_BYTE_BUDGET` and `TILE_CACHE_BYTES` are tuned to gzip-JSON `local.bin` bytes, a stand-in for decoded heap. The store reader's `bytes(tx, ty)` returns the tile's home chain count × **`STREET_CHAIN_BYTES = 38`**: CT 1992's `local.bin` bytes per routable chain, 7,056,082 / 188,333 = 37.5, rounded up. So both formats spend the same heap per budget.
11. **Route preview from `lines.bin`.** The edge → line lookup is written, read and tested (`LinesReader.edgeLine`). Wiring a progressive preview into the planner is deferred until Task 8's stitch timing says it is needed.

## Review Focus

1. **Descending and one-number ranges.** `to < from` (zigzag deltas) and `from === to`, each through address v3 and back. Tested in Task 5.
2. **Loop chains, two-point chains and short chains.** These are start = end, no interior, and two ends in one cell. They must survive DP, quantize, nudge and stitch, and a loop graph member must stitch forward. Tested in Tasks 2 and 4.
3. **West- and south-of-origin tiles.** Negative `tx`/`ty`, Alaska and the Aleutians (tx near −3,600), in `hilbertIndex`, Morton keys and chain-id packing. Tested in Task 1.
4. **Stale and dead street workers.** A street-worker answer that arrives after a newer view, an edition switch or the worker's death. It must be dropped, the worker respawned and the view asked again, never drawn into the wrong edition. Tested in Task 10.
5. **Corrupt or foreign bytes.** An unknown codec byte, a v2 file given to a v3 reader, a truncated block, or a directory entry past the Blob's end. Each must throw an error naming the file and tile/core, never return empty. Tested in Tasks 1, 3, 4 and 5.

---

### Task 1: Codec primitives and the deterministic length

**Files:**
- Create: `apps/atlas/tiger/codec.ts`, `apps/atlas/tiger/street-length.ts`
- Test: `apps/atlas/tiger/codec.test.ts`, `apps/atlas/tiger/street-length.test.ts`

**Interfaces:**
- Produces (`codec.ts`):
  - `STREET_FORMAT_VERSION = 3`, `CODEC_DEFLATE_RAW = 0`, `type Deflate = (bytes: Uint8Array) => Uint8Array`
  - `class ByteWriter { uvarint(n: number): this; svarint(n: number): this; u8(n: number): this; bytes(b: Uint8Array): this; finish(): Uint8Array }`. Varints are exact to 2^53 and use arithmetic, not bitwise ops.
  - `class ByteReader { constructor(b: Uint8Array, what: string); uvarint(): number; svarint(): number; u8(): number; bytes(n: number): Uint8Array; readonly done: boolean }`. An overrun throws `` `${what}: truncated` ``.
  - `writeStreetHeader(magic: string, codec?: number): Uint8Array`: 12 bytes, laid out as magic, u32 LE version, u8 codec, then 3 zero bytes.
  - `readStreetHeader(head: Uint8Array, magic: string, what: string): { codec: number }`. It throws on a wrong magic, a wrong version, or `` `${what}: codec ${n} is not supported` ``.
  - `inflateRaw(src: Uint8Array | Blob): Promise<Uint8Array>`, using `DecompressionStream("deflate-raw")`.
  - `HILBERT_OFFSET = 4096`, `HILBERT_ORDER = 13`, `hilbertIndex(tx: number, ty: number): number`. It throws if `tx + 4096` or `ty + 4096` is outside 0..8191.
  - `mortonKey(x: number, y: number): number` for 0 ≤ x, y < 4096.
  - `CHAIN_ID_STRIDE = 65536`, `chainId(tileIndex: number, i: number): number`, `splitChainId(id: number): [number, number]`
- Produces (`street-length.ts`):
  - `STREET_Q = 20`, `quantCell(micro: number): number` (`Math.floor(micro / 20)`), `cellMicro(cell: number): number` (`cell * 20 + 10`)
  - `cosPoly(rad: number): number`: the even Taylor polynomial through x¹⁴, Horner on x², for |x| ≤ 1.6
  - `streetMeters(pts: [number, number][]): number`. Per segment it computes `R × sqrt(dφ² + (dλ·cosPoly(mean φ))²)` with `R = 6_371_008.8`, using only `+ − × ÷` and `Math.sqrt`.
  - `streetCm(pts: [number, number][]): number`, equal to `Math.round(streetMeters(pts) * 100)`

- [ ] **Step 1: Write the failing tests**
  - `codec.test.ts`:
    - "varints round-trip 0, 1, 127, 128, 2^31, 2^53 − 1 and negatives";
    - "a short buffer throws `<what>: truncated`";
    - "header refuses ATL1 given for ATS1, version 2, and codec 7" (exact messages);
    - "inflateRaw undoes node:zlib deflateRawSync";
    - "hilbertIndex is a bijection on a 64×64 window at tx −3,600..−3,537, ty 1,000..1,063 (Aleutians) and at tx 1,400 (Wyoming)";
    - "hilbertIndex(-4097, 0) throws";
    - "mortonKey orders (0,0) < (1,0) < (0,1) < (1,1)";
    - "chainId(321_999, 65_535) splits back".
  - `street-length.test.ts`:
    - "cosPoly within 1e-12 of Math.cos on 0..1.6";
    - "streetCm within 0.01% of chainCm on a 40°N 1 km east–west line, a 1 km north–south line and a 30-point curve at 61°N";
    - "streetCm is the same over 1,000 repeated runs, and over a copy of the input";
    - "quantCell nests: a point and its cell centre share a tile and a bucket for µdeg −179,999,990..−179,999,950 and 41,549,990..41,550,010".
- [ ] **Step 2: Run them and see them fail**
  Run: `bun test apps/atlas/tiger/codec.test.ts apps/atlas/tiger/street-length.test.ts`. Expected: FAIL, with the modules not found.
- [ ] **Step 3: Implement the two modules** with the signatures above. They have no imports beyond `../must.ts`.
- [ ] **Step 4: Run the tests and see them pass**
  Run: the same command. Expected: PASS.
- [ ] **Step 5: Commit**
  ```bash
  git add apps/atlas/tiger/codec.ts apps/atlas/tiger/street-length.ts apps/atlas/tiger/codec.test.ts apps/atlas/tiger/street-length.test.ts
  git commit -m "feat(atlas): v3 codec primitives and deterministic street length"
  ```

### Task 2: Generalize, quantize and nudge (builder geometry stage)

**Files:**
- Create: `scripts/atlas/tiger/quantize.ts`
- Test: `scripts/atlas/tiger/quantize.test.ts`

**Interfaces:**
- Consumes: Task 1 `quantCell`, `cellMicro`, `STREET_Q`; `tileOfMicro` from `format.ts`.
- Produces:
  - `STREET_DP_METERS = 4`
  - `douglasPeucker(pts: [number, number][], meters: number): [number, number][]`. It keeps index 0 and the last index; distances are local metres, using `cosPoly` at the chain's mean latitude.
  - `interface NodeEnd { point: [number, number]; layer: 0 | 1; tlid: number }`, one per routable chain end.
  - `planNudges(ends: NodeEnd[]): { moves: Map<string, [number, number]>; count: number }`. Keys are `` `${lon},${lat},${layer}` `` of the exact µdeg point; values are the new cell.
    - A collision is two distinct exact points of one layer in one cell.
    - The node with the larger minimum TLID moves, in ascending order of the moving nodes' min TLID.
    - It goes to the first free same-layer cell of the same tile, in this order: E, N, W, S, NE, NW, SW, SE, then the 16 cells of ring 2 clockwise from E.
    - It throws when none is free.
  - `finalPoints(pts: [number, number][], ends: [0 | 1, 0 | 1] | null, moves: Map<string, [number, number]>): [number, number][]`. It runs DP 4 m, quantizes, applies `moves` to the two ends (`ends` null for drawn-only chains: no nudge) and returns µdeg cell centres. Consecutive duplicate interior points are dropped; ends are never dropped.
  - `homeTile(pts: [number, number][], tileDeg: number): [number, number]`: the tile of the final bbox's south-west corner.

- [ ] **Step 1: Write the failing tests**
  - "DP keeps both ends, and keeps a 5 m bump while dropping a 3 m one";
  - "a loop chain (start = end) keeps start and end and stays a loop";
  - "a two-point chain is unchanged by DP";
  - "two exact nodes 3 µdeg apart in one cell, same layer: the higher-min-TLID node moves to the E cell";
  - "same point, different layers: no move";
  - "a node in the tile's east column cannot move E and goes N";
  - "connectivity: on Middlesex 1992 and 2006 (layered with `layerChains`), the quantized node graph has exactly the exact node graph's components and degree sequence, and no chain whose ends were two nodes has equal final ends";
  - "planNudges is the same for the ends given in any order";
  - "streetCm within 0.01% of chainCm on every Middlesex 1992 routable chain (`ctFiles`)";
  - "Middlesex 1992 and 2006 have 0 interiorNodePoints" (an interior final point equal to some chain's final end point, same tile).
- [ ] **Step 2: Run them and see them fail**
  Run: `bun test scripts/atlas/tiger/quantize.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `quantize.ts`** with the signatures above.
- [ ] **Step 4: Run the tests and see them pass**
  Run: the same command. Expected: PASS.
- [ ] **Step 5: Commit**: `git add scripts/atlas/tiger/quantize.ts scripts/atlas/tiger/quantize.test.ts`, then `git commit -m "feat(atlas): street geometry stage — DP 4 m, q=20, topology-keeping nudges"`

### Task 3: `streets.bin` codec and its drawing reader

**Files:**
- Create: `apps/atlas/tiger/streets.ts`
- Test: `apps/atlas/tiger/streets.test.ts`

**Interfaces:**
- Consumes: Task 1 `ByteWriter`/`ByteReader`, header functions, `inflateRaw`, `hilbertIndex`, `mortonKey`, `chainId`, `cellMicro`/`quantCell`. `Feature` from `names.ts`, `TigerClass` from `classes.ts`.
- Produces:
  - `type StreetClass = readonly [cfcc: string, cls: TigerClass | null]`
  - The chain the builder hands in: `interface StreetChain { pts: [number, number][] /* final µdeg cell centres */; classIdx: number; ends: [0 | 1, 0 | 1]; primary: Feature | null; alts: Feature[]; state: string /* FIPS, "" when the two sides differ or for drawn-only chains */; tlid: number }`
  - `orderTileChains(chains: StreetChain[], tx: number, ty: number): StreetChain[]`: Morton of the start cell relative to the tile origin, then TLID.
  - `encodeTileGeometry(tx: number, ty: number, chains: StreetChain[], deflate: Deflate): Uint8Array`. It writes the spec's columns `nodes`, `refs`, `class` (`classIdx × 4 + end0 + 2·end1`), `npts` and `pts`, each length-prefixed, then deflates them. The tile's node table is keyed by (cell, layer).
  - `encodeBucketNames(tiles: StreetChain[][], deflate: Deflate): Uint8Array`. Tiles are in Hilbert order. It holds:
    - the sorted `dirp|name|type|dirs` table;
    - the bucket's sorted FIPS list;
    - per chain, `alts.length × 2 + (primary ? 1 : 0)`, the name ids, then the state index (0 = none).
  - Pure layout helpers, for Task 6's Node-only streaming writer:
    - `encodeStreetDirectory(entries: StreetDirEntry[], deflate)`;
    - `encodeBucketTable(rows: { bx: number; by: number; length: number }[], deflate)`;
    - `encodeVisitors(byTile: Map<number, number[]>, deflate)`;
    - `encodeStreetsFile(tiles: { tx: number; ty: number; block: Uint8Array; chains: number; reachE: number; reachN: number }[], buckets: { bx: number; by: number; block: Uint8Array }[], visitors: Map<number, number[]>, deflate): Uint8Array`, the whole file in memory, for tests and `memoryStreetDisc`.
  - The file layout:
    - a 52-byte header: the 12-byte street header, then u32 `tileMicro` (50,000), u32 `bucketTiles` (10), u32 `q` (20), u64 `dirOffset`, u32 `dirLen`, u64 `bucketsOffset`, u32 `bucketsLen`, u32 `visitorsLen` (visitors follow the bucket table);
    - geometry blocks in directory order;
    - names blocks in bucket order;
    - then the three deflated sections.
  - `interface StreetDirEntry { tx: number; ty: number; offset: number; length: number; chains: number; reachE: 0 | 1 | 2 | 3; reachN: 0 | 1 | 2 | 3 }`
  - `interface TileGeometry { index: number; coords: Int32Array /* µdeg lon,lat interleaved */; starts: Uint32Array /* chains + 1 */; classIdx: Uint8Array; ends: Uint8Array /* end0 + 2·end1 */ }`
  - `interface StreetStore`:
    - `readonly tiles: number`, `entry(index: number): StreetDirEntry`, `find(tx: number, ty: number): number` (−1 when absent);
    - `homeTile(id: number): [number, number]`, `visitors(index: number): number[]`;
    - `geometry(index: number): Promise<TileGeometry>`, `geometryRun(from: number, to: number): Promise<TileGeometry[]>` (one Blob slice for a contiguous run);
    - `names(index: number): Promise<TileNames>`, where `interface TileNames { primary: (Feature | null)[]; alts: Feature[][]; state: string[] }`;
    - `readonly classes: readonly StreetClass[]`.
  - `openStreetStore(blob: Blob, classes: readonly StreetClass[]): Promise<StreetStore>`. It reads the header and the three sections once.
  - `coalesceRuns(indices: number[], maxGapTiles: number): [number, number][]`, which is pure.

- [ ] **Step 1: Write the failing tests**
  - "a hand-made tile round-trips":
    - three chains: a loop, a shared node with a back-reference, a layer-1 end;
    - `geometry()` gives the same µdeg points, classIdx and end bits;
    - `names()` gives the same features and state.
  - "chains come back in `orderTileChains` order, and `chainId(index, i)` names the i-th";
  - "the directory is in Hilbert order and `find` locates tiles at tx −3,600 and 1,400";
  - "visitors round-trip";
  - "`coalesceRuns([1, 2, 3, 7, 8], 1)` gives `[[1, 3], [7, 8]]`";
  - "the same chains in any input order give the same bytes";
  - "an unknown codec byte, a truncated geometry block and a directory entry past the Blob each throw, naming `streets.bin` and the tile".
- [ ] **Step 2: Run them and see them fail**
  Run: `bun test apps/atlas/tiger/streets.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `streets.ts`** with the signatures above. Decoded tiles are not cached here; callers cache.
- [ ] **Step 4: Run the tests and see them pass**
  Run: the same command. Expected: PASS.
- [ ] **Step 5: Commit**: `git add apps/atlas/tiger/streets.ts apps/atlas/tiger/streets.test.ts`, then `git commit -m "feat(atlas): streets.bin codec and reader"`

### Task 4: `graph.bin` v3 and `lines.bin` codecs

**Files:**
- Create: `apps/atlas/tiger/graph3.ts`, `apps/atlas/tiger/lines.ts`
- Modify: `scripts/atlas/tiger/find.ts` (`highwayRows`, `find.ts:52`), `scripts/atlas/tiger/disc.ts` (its one `highwayRows` call)
- Test: `apps/atlas/tiger/graph3.test.ts`, `apps/atlas/tiger/lines.test.ts`, `scripts/atlas/tiger/find.test.ts` (existing; must stay green)

**Interfaces:**
- Consumes: Task 1; `TigerGraph`, `GraphRoad` and `drawClass` from `format.ts`/`classes.ts`; Task 2 `douglasPeucker`.
- Produces (`graph3.ts`):
  - `canonicalGraph(g: TigerGraph): TigerGraph`: nodes sorted (lon, lat, layer), edges kept in index order, adjacency rebuilt in edge-index order.
  - `encodeGraph3(g: TigerGraph, deflate: Deflate): Uint8Array`:
    - "ATG3"; one deflated stream holding the counts;
    - nodes as q = 10 delta svarints (it throws if a coordinate is not a multiple of 10) plus a layer byte;
    - edges as (a, svarint b − a, cm, road) uvarints;
    - members per edge (count, then `zigzag(Δid) × 2 + reversed`);
    - `roads` as a JSON string table.
  - `decodeGraph3(bytes: Uint8Array): Promise<TigerGraph>`. It returns `canonicalGraph`'s form; `geomOffset` is an empty `Float64Array`, `tlids` holds chain ids, and `memberReversed: Uint8Array` is a new optional `TigerGraph` field.
- Produces (`lines.ts`):
  - `LINE_LEVELS = [{ meters: 100, q: 200 }, { meters: 20, q: 50 }] as const`
  - `encodeLines(g: TigerGraph, line: (edge: number) => [number, number][], deflate: Deflate): Uint8Array`:
    - "ATN1";
    - 1° cells by the edge midpoint, with a cell directory of (cx, cy, offset, length, edges);
    - per edge in a cell: a `drawClass` byte, then for each level a point count and q-unit deltas, end points included;
    - an edge → (cell, index) map section.
  - `interface LineBatch { cls: "P" | "S" | "A" | "L" | "O"; coords: Int32Array; starts: Uint32Array }`
  - `interface LinesReader { inBox(box: [number, number, number, number], level: 0 | 1, classes: readonly string[]): Promise<LineBatch[]>; edgeLine(edge: number, level: 0 | 1): Promise<[number, number][]> }`, with `openLines(blob: Blob): Promise<LinesReader>`
- Modifies: `highwayRows(graph: TigerGraph, line: (edge: number) => [number, number][]): HighwayRow[]`. The legacy caller passes `decodeLine` slices of the geom buffer.

- [ ] **Step 1: Write the failing tests**
  - `graph3.test.ts`:
    - "a Middlesex 1992 graph (Task 2 points, `buildGraph` over chains whose tlid is a chain id) round-trips to `canonicalGraph`";
    - "the same graph with its nodes given in another order encodes to the same bytes";
    - "a loop member keeps its reversed bit";
    - "a node at 41.5500015° is refused (not a multiple of 10 µdeg)";
    - "ATG1 bytes and codec 7 are refused by name".
  - `lines.test.ts`:
    - "level-0 and level-1 lines keep each edge's end points exactly (at q) and stay within 100 m / 20 m of the full line";
    - "inBox returns only cells meeting the box, grouped by class, filtered to `classes`";
    - "edgeLine(e) equals the line inBox gave for e";
    - "a truncated cell block throws naming `lines.bin`".
  - `find.test.ts` still passes, unchanged.
- [ ] **Step 2: Run them and see them fail**
  Run: `bun test apps/atlas/tiger/graph3.test.ts apps/atlas/tiger/lines.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement both modules and the `highwayRows` signature change.** Add the optional `memberReversed?: Uint8Array` to `TigerGraph` in `format.ts`.
- [ ] **Step 4: Run the tests and see them pass**
  Run: `bun test apps/atlas/tiger/graph3.test.ts apps/atlas/tiger/lines.test.ts scripts/atlas/tiger/find.test.ts apps/atlas/tiger/format.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** the five files by path: `feat(atlas): graph.bin v3 and lines.bin codecs`.

### Task 5: Address shard v3

**Files:**
- Create: `apps/atlas/tiger/address3.ts`
- Modify: `apps/atlas/tiger/format.ts` (`AddressShard` gains `cores(): string[]`; the v1 reader implements it)
- Test: `apps/atlas/tiger/address3.test.ts`

**Interfaces:**
- Consumes: Task 1; `AddressEntry`, `addressShardReader` from `format.ts`.
- Produces:
  - `interface PostingRange { from: number; to: number; imputed: boolean; zip: string; place: string; cousub: string }`
  - `interface AddressPosting { core: string; dirp: string; type: string; dirs: string; chainId: number; L: PostingRange[]; R: PostingRange[] }`
  - `class AddressShard3Builder { add(p: AddressPosting): void; readonly count: number /* entries = ranges */; finish(deflate: Deflate): Uint8Array }`:
    - "ATA3"; postings sorted by (core, chainId, variant);
    - blocks cut once their encoded postings pass 8,192 bytes, cores prefix-compressed and restarting each block;
    - a directory of each block's first core, offset and length;
    - deflated per-shard dictionaries for zip, `place|cousub` and `dirp|type|dirs`;
    - a posting is encoded as the spec's § "address/<ss>.bin v3" says.
  - `openAddressShard(blob: Blob, homeTile: (chainId: number) => [number, number]): Promise<AddressShard>`. It dispatches on the magic: "ATA1" goes to `addressShardReader`, "ATA3" to the v3 reader.
    - `lookup(core)` binary-searches the directory and inflates the blocks whose core range holds it (more than one when a core spans blocks).
    - It returns one `AddressEntry` per range, with `tlid = chainId` and `tile = homeTile(chainId)`, in the order v1 would (entry JSON sort).

- [ ] **Step 1: Write the failing tests**
  - "every Middlesex 2006 entry (from `addressEntries` with `tlid` as a fake chain id) comes back, field for field, via lookup of each core";
  - "a descending range (to < from), a one-number range and a side with three ranges round-trip";
  - "a core spread over three blocks is found whole";
  - "the same postings in any order give the same bytes";
  - "an absent core gives []";
  - "`openAddressShard` reads a v1 shard unchanged";
  - "codec 7 and a truncated block throw, naming `address shard` and the core".
- [ ] **Step 2: Run them and see them fail**
  Run: `bun test apps/atlas/tiger/address3.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `address3.ts` and `cores()`.**
- [ ] **Step 4: Run the tests and see them pass**
  Run: `bun test apps/atlas/tiger/address3.test.ts apps/atlas/tiger/format.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** the three files by path: `feat(atlas): address shard v3 postings`.

### Task 6: The street bucket pass

**Files:**
- Modify: `scripts/atlas/tiger/buckets.ts`
  - `countyPass` files every road chain, drawn-only ones (`cls === null`) included.
  - `runBuckets` skips drawn-only records before `mergeCopies`/`layerChains`, so legacy output is byte-identical.
- Create: `scripts/atlas/tiger/street-pass.ts`, `scripts/atlas/tiger/streets-writer.ts`
- Test: `scripts/atlas/tiger/street-pass.test.ts`; `scripts/atlas/tiger/buckets.test.ts` and `disc.test.ts` (existing, unchanged, must stay green)

**Interfaces:**
- Consumes: Tasks 1–5; `mergeCopies` (export it from `buckets.ts`), `layerChains`, `topoOf`, `inGraphChain`, `effectiveClass`'s result (`TigerChain.cls`), `GraphSpool` (gains a constructor argument `cm: (pts) => number`, default `chainCm`).
- Produces:
  - `interface StreetSink { tile(index: number, tx: number, ty: number, block: Uint8Array, chains: number, reachE: number, reachN: number): void; names(bx: number, by: number, block: Uint8Array): void; graphChain(c: TopoChain /* tlid = chain id, final pts */): void; posting(state: string, p: AddressPosting): void; visitor(visitedIndex: number, id: number): void }`
  - `interface StreetPassStats { tiles: number; chains: number; drawnOnly: number; nudges: number; visitors: number; interiorNodePoints: number; tlidOfChain?: Map<number, number> }`
  - `runStreetBuckets(src: BucketSource, o: BucketOptions & { classes: Map<string, number> /* "cfcc|cls" → index, filled as met */; keepTlids?: boolean }, sink: StreetSink): StreetPassStats`:
    - **Pass 1, per bucket:**
      - merge; layer the routable chains;
      - record the seams;
      - run `planNudges` over the ends whose exact point lies in this bucket;
      - compute each chain's `finalPoints` with the nudges known so far for its own bucket's ends;
      - record its home tile.
    - **Between passes:** all home tiles are sorted by `hilbertIndex`, giving `tileIndex`.
    - **Pass 2, per bucket:**
      - `finalPoints` with the global nudge map;
      - each home tile in this bucket: `orderTileChains` → chain ids → `encodeTileGeometry`;
      - the bucket's `encodeBucketNames`;
      - graph chains (routable, `inGraphChain`), homed here;
      - postings, homed here, sides filed by state as `addressEntries` does;
      - visitors for this bucket's tiles: chains whose bbox reaches more than one tile past their home, spooled as (visited index, home index, TLID).
    - **After all buckets:** visitors are resolved through a TLID → chain id map kept only for those long chains.
  - `streets-writer.ts`: `class StreetsWriter { constructor(workPath: string); tile(...the StreetSink.tile arguments); names(bx, by, block); visitor(visitedIndex, id); finish(outPath: string, deflate: Deflate): { bytes: number; namesBytes: number } }`. It spools blocks, then writes them in directory order using Task 3's `encodeStreetDirectory`, `encodeBucketTable` and `encodeVisitors`.
  - `memoryStreetDisc(v: Vintage, o?: BucketOptions): { streets: Uint8Array; graph: TigerGraph; lines: Map<number, [number, number][]>; postings: Map<string, AddressPosting[]>; classes: StreetClass[]; stats: StreetPassStats }`, exported from `street-pass.ts` for tests. It builds Middlesex in memory through `memoryBuckets` + `runStreetBuckets` (`keepTlids: true`) + `buildGraphFrom` (cm = `streetCm`).

- [ ] **Step 1: Write the failing tests** (`street-pass.test.ts`):
  - "every Middlesex 1992/2006 road chain is in exactly one home tile, drawn-only ones with class null";
  - "graph chains' final points equal their store points (decoded via `openStreetStore`)";
  - "posting count equals `addressEntries` count";
  - "two-county duplicate filing (`disc.test.ts`'s Middlesex-twice trick) in either order gives identical sink output";
  - "bucketDeg 0.1 and 0.5 give the same tiles' bytes and the same graph";
  - "interiorNodePoints is 0";
  - "a chain spanning three tiles is a visitor of the third";
  - "a tile given 65,536 chains throws naming it".
- [ ] **Step 2: Run them and see them fail**
  Run: `bun test scripts/atlas/tiger/street-pass.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `runStreetBuckets`, `StreetsWriter`, the `countyPass`/`runBuckets` drawn-only filing and the `GraphSpool` cm parameter.
- [ ] **Step 4: Run the tests and see them pass**
  Run: `bun test scripts/atlas/tiger/street-pass.test.ts scripts/atlas/tiger/buckets.test.ts scripts/atlas/tiger/disc.test.ts`. Expected: PASS. The legacy outputs are byte-unchanged.
  - `buckets.test.ts:158`/`:170` count bucket records. With drawn-only chains filed, a record count may rise. Update only a count that measures *records*, never one that measures tiles, graph or address output, and say so in the commit message.
- [ ] **Step 5: Commit** the changed and new files by path: `feat(atlas): street bucket pass — one home per chain, chain ids, visitors`.

### Task 7: Disc writer, CLI, meta, fixture and pins (plus Phase 4 part report)

**Files:**
- Modify: `scripts/atlas/tiger/disc.ts`
  - `DISC_PATHS` gains `streets: "/streets.bin"` and `lines: "/routing/lines.bin"`;
  - `TigerDiscBuild` gains a `landmarks` list collected in `addCounty`, and `buildStreets()`;
  - `discMeta` takes `format`.
- Modify: `scripts/atlas/tiger/find.ts`: `placesFile(localities, counties, zips, landmarks?)`.
- Modify: `apps/atlas/tiger/format.ts`: `PlacesFile.landmarks?: { name: string; lon: number; lat: number }[]` (degrees, 6 decimals, sorted by lon, lat, name).
- Modify: `scripts/atlas/build-tiger-edition.mjs`:
  - `--format street|pmtiles`, default `street`;
  - for `street`: no tippecanoe and no tippecanoe version check; `tools` holds xorriso only; `--max-zoom` is refused.
- Create: `apps/atlas/tiger/draw-zoom.ts` (`ROAD_MINZOOM = { P: 4, S: 6, A: 8, L: 10, O: 11 } as const`, `PLACE_MINZOOM = 7`). The build script imports it instead of its own copy.
- Create: `scripts/atlas/tiger/part-bracket.ts`
- Create (generated): `test-fixtures/atlas-1992-ct-street.iso`, `test-fixtures/atlas-1992-ct-street.iso.json`, `test-fixtures/tiger/pins/atlas-{1992,2000,2006}-ct-street.json`
- Test: `scripts/atlas/tiger/disc.test.ts` (add cases), `scripts/atlas/tiger/part-bracket.test.ts`

**Interfaces:**
- Consumes: Task 6.
- Produces:
  - `TigerDiscBuild.buildStreets(disc: string, states: string[], log?: (m: string) => void): StreetResult`. It writes:
    - `streets.bin`;
    - `routing/graph.bin` (ATG3), `routing/lines.bin`;
    - `address/<ss>.bin` (ATA3; an empty valid shard for a covered state with no postings);
    - `places.json.gz` (with `landmarks`), `find/highways.json.gz`.
  - `interface StreetResult { parts: { streets: number; streetsNames: number; graph: number; lines: number; address: number; places: number; highways: number }; pass: StreetPassStats; graph: GraphBuildStats; addressStates: string[]; addressEntries: Record<string, number>; addressDropped: Record<string, number>; highways: number; classes: StreetClass[] }`
  - `discMeta({ ..., format: "street", classes })` gives `{ version: 1, volumeLabel, format: "street", bbox, builtFrom, routing: 1, datum: "NAD83", tiger: { year, tileDeg: 0.05, bucketDeg: 0.5, q: 20, streets, graph, lines, places, highways, address, states, classes } }`. The `"pmtiles"` form is unchanged.
  - `<iso>.json` for street builds:
    - `parts` = `StreetResult.parts`;
    - `counts` adds `nudges`, `visitors`, `interiorNodePoints`, `drawnOnlyChains` and `streetTiles` (the legacy `tiles` key is absent);
    - `compare-pin.ts` is unchanged.
  - `part-bracket.ts`:
    - `CD_BYTES = 681_574_400`;
    - `SPEC_BRACKETS: Record<1992 | 2000 | 2006, Record<"geometry" | "names" | "address" | "graph" | "lines", [number, number]>>` in MB, from the spec's national table;
    - `bracketReport(record: Json): string[]` gives one line per part, measured against the bracket, then the total against `CD_BYTES` with the margin.
    - CLI: `bun scripts/atlas/tiger/part-bracket.ts <iso.json>`.

- [ ] **Step 1: Write the failing tests**
  - `disc.test.ts`:
    - "buildStreets on Middlesex 2006 writes the seven files and meta says format street with `classes`";
    - "the counties' order does not change a byte (street)";
    - "an uncovered state's sides are counted in addressDropped";
    - "places.json.gz carries Middlesex's RT7 landmarks".
  - `part-bracket.test.ts`: "a record over the CD flags the total; geometry outside its bracket is marked".
- [ ] **Step 2: Run them and see them fail**
  Run: `bun test scripts/atlas/tiger/disc.test.ts scripts/atlas/tiger/part-bracket.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `buildStreets`, the meta change, the landmarks, the CLI flag, `draw-zoom.ts` and `part-bracket.ts`.
- [ ] **Step 4: Run the tests and see them pass**
  Run: the same command. Expected: PASS.
- [ ] **Step 5: Build the CT fixture and pins** (needs the local source mirror; if it is absent, this step is the controller's)
  ```bash
  for y in 1992 2000 2006; do
    bun scripts/atlas/build-tiger-edition.mjs --year $y --states 09 --mirror ~/Library/Caches/pc/tiger-sources \
      --out "$TMPDIR/atlas-$y-ct-street.iso"
  done
  ```
  - Expected: each prints `WROTE`.
  - Copy each `.iso.json` to `test-fixtures/tiger/pins/atlas-$y-ct-street.json`. Copy the 1992 ISO and its JSON to `test-fixtures/atlas-1992-ct-street.iso(.json)`.
  - Rebuild 1992 once more; `bun scripts/atlas/tiger/compare-pin.ts <new>.iso.json test-fixtures/tiger/pins/atlas-1992-ct-street.json` must print `identical`.
  - Record each year's part sizes against the spec's CT column ("3.21 MB" 1992, "3.43 MB" 2006) in the commit message.
  - **The legacy path is untouched:** `bun scripts/atlas/build-tiger-edition.mjs --year 1992 --states 09 --mirror … --format pmtiles --max-zoom 12` (pinned tippecanoe), then `compare-pin.ts` against `test-fixtures/tiger/pins/atlas-1992-ct.json` must print `identical`. If the pin was recorded at another zoom, match its `parts.pmtiles` to the z12 fixture's 6,139,190 bytes first.
- [ ] **Step 6: Commit** the modified sources, the new scripts, the fixture ISO + JSON and the three pins by path: `feat(atlas): street-format disc build, CT fixture and pins`.

### Task 8: Routing on the street store

**Files:**
- Modify: `apps/atlas/editions.ts`: `TigerMeta` becomes the union `{ format: "pmtiles"; …today's fields } | { format: "street"; year; streets; graph; lines; places; highways; address; states; classes: StreetClass[] }`. `tigerMeta()` parses both and keeps the `tileDeg` check.
- Modify: `apps/atlas/data-source.ts`: `TigerFiles` becomes the matching union with a `format` tag; `tigerFilesAt` fills either.
- Modify: `apps/atlas/tiger/plan.ts`:
  - `TigerSource` gains `format` and `homeTile(id: number): [number, number]`, which throws on a pmtiles disc;
  - `openTigerSource` dispatches on format.
- Modify: `apps/atlas/tiger/graph-router.ts`: export `STREET_CHAIN_BYTES = 38`.
- Create: `apps/atlas/tiger/street-routing.ts`, `scripts/atlas/tiger/street-fixture.ts`
- Modify: `scripts/atlas/tiger/routing-fixture.ts` (`routingFixtureFromIso` reads either format)
- Modify: `scripts/atlas/tiger/oracle.ts`: extract and export `samplePairs(fx: RoutingFixture, opts: { pairs: number; seed: number; farMeters?: number })`, the pair generator `runOracle` already uses.
- Modify: existing tests that build `TigerFiles` by hand add `format: "pmtiles"` (`scripts/atlas/tiger/address-search.test.ts`, `scripts/atlas/tiger/plan.test.ts`).
- Create: `scripts/atlas/tiger/stitch-timing.ts`
- Test: `scripts/atlas/tiger/oracle.test.ts` (add street cases), `scripts/atlas/tiger/format-parity.test.ts`, `apps/atlas/tiger/street-routing.test.ts`

**Interfaces:**
- Consumes: Tasks 3, 4 and 6.
- Produces (`street-routing.ts`):
  - `routingChains(store: StreetStore, index: number): Promise<TileChain[]>`: the routable chains homed in the tile.
    - `tlid` is the chain id, `pts` is µdeg and `cm` is `streetCm(pts)`.
    - `topoInput` runs once per distinct name set per bucket, with state = `STATE_NAMES[fips]`.
    - Roads, identities and `ends` are shared exactly as `tileReader` shares them today.
  - `streetTileReader(store: StreetStore, cacheTiles?: number): TileReader`. `tile(tx, ty)` returns today's contract: every routable chain whose bbox touches (tx, ty). It gathers:
    - the home tile;
    - W when W's `reachE ≥ 1`, S when S's `reachN ≥ 1`, SW when both;
    - the visitors;
    - filtered by bbox, each chain once.
    `bytes(tx, ty)` is `entry.chains × STREET_CHAIN_BYTES`, or 0 when absent.
  - `stitchEdge(store: StreetStore, g: TigerGraph, edge: number, geometry: (index: number) => Promise<TileGeometry>): Promise<[number, number][]>`. It reads member points straight from the home tiles' geometry (no names, no `topoInput`), joins the members in order, reverses a member when `memberReversed` says so, and keeps each junction point once. It throws if consecutive members do not meet.
  - `geometryCache(store: StreetStore, size = 256): (index: number) => Promise<TileGeometry>`: an LRU by home-tile index, owned by the source for stitching only. It is separate from `cachedTiles`, which is keyed by (tx, ty) results.
- `openTigerSource` (street):
  - `graph = decodeGraph3`;
  - `tiles = cachedTiles(streetTileReader(store))`;
  - `line(edge)` = `stitchEdge` over the source's own `geometryCache`;
  - `places`/`highways` as today.
- Produces (`street-fixture.ts`): `streetRoutingFixture(v: Vintage): Promise<RoutingFixture & { tlidOf: Map<number, number> }>`. It takes `memoryStreetDisc(v)`, opens the bytes with `openStreetStore` over a Blob, and decodes every tile with `streetTileReader` and every edge with `stitchEdge`, exactly as the worker reads them.
  - Its `blockBytes`, and the street branch of `routingFixtureFromIso`, are filled with `streetTileReader`'s `bytes(tx, ty)` (chains × `STREET_CHAIN_BYTES`), never compressed block lengths. The oracle's budget must be the app's.
- `stitch-timing.ts <street.iso> <pmtiles.iso> [--routes 40] [--seed 1]` prints p50/p95 of `planTiger` total ms and of the line-gathering ms for both discs on the same long pairs.

- [ ] **Step 1: Write the failing tests**
  - `street-routing.test.ts`:
    - "for every Middlesex tile, `tile(tx, ty)`'s TLIDs (via `tlidOf`) are a subset of legacy local.bin's tile, and every legacy chain missing from it has a final bbox that does not touch the tile (DP may drop the point that reached it)";
    - "every graph edge's stitched line equals the graph build's line";
    - "`bytes` is chains × 38".
  - `oracle.test.ts`: "oracle 1992 street" and "oracle 2006 street", with the same assertions as the legacy cases (`approximateIsMiss: true`; no mixed, misses or noRouteBudget).
  - `format-parity.test.ts`: for `samplePairs(…, { pairs: 150, seed: 7 })` on 1992 and 2006, route both fixtures with `routeLeg`. Expect either the street TLID sequence mapped through `tlidOf` to equal the legacy sequence, or the cm to be within 0.05%. Print the counts of each.
- [ ] **Step 2: Run them and see them fail**
  Run: `bun test apps/atlas/tiger/street-routing.test.ts scripts/atlas/tiger/oracle.test.ts scripts/atlas/tiger/format-parity.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the modules, the unions and the dispatch.
- [ ] **Step 4: Run the tests and see them pass**
  Run: the Step 2 command plus `bun test scripts/atlas/tiger/plan.test.ts scripts/atlas/tiger/address-search.test.ts apps/atlas/route-client.test.ts`. Expected: PASS, with the legacy cases unchanged.
- [ ] **Step 5: Run the oracle on the street CT disc**
  Run: `bun scripts/atlas/tiger/oracle-iso.ts test-fixtures/atlas-1992-ct-street.iso`. Expected: `PASS`.
- [ ] **Step 6: Time the stitching**
  Run: `bun scripts/atlas/tiger/stitch-timing.ts test-fixtures/atlas-1992-ct-street.iso test-fixtures/atlas-1992-ct.iso`.
  - Expected: street p95 total ≤ legacy p95 × 1.1.
  - If it misses, stop and report. The fallback line column is a spec decision (ruling 5), not this task's.
  - Wyoming is a controller step: build `--year 2006 --states 56` in both formats, then run the oracle and the timing on each.
- [ ] **Step 7: Commit** all touched files by path: `feat(atlas): route on the street store; stitched edge lines`.

### Task 9: Address search on the street store, and parity

**Files:**
- Modify: `apps/atlas/route-worker.ts`: `addressShard` awaits `tigerSource(edition)` and opens with `openAddressShard(blob, src.homeTile)`.
- Modify: `apps/atlas/address-search.ts`, only if typing requires it. The hit id stays `` `addr:${tlid}:${side}:${number}` `` with tlid = chain id.
- Test: `scripts/atlas/tiger/address-parity.test.ts`; `scripts/atlas/tiger/address-search.test.ts` (add a street-disc describe running its existing queries)

**Interfaces:**
- Consumes: Task 5 `openAddressShard`, Task 7 `buildStreets`, Task 8 `TigerSource.homeTile`.

- [ ] **Step 1: Write the failing tests**
  - `address-parity.test.ts`: for 1992, 2000 and 2006 Middlesex, build both formats with one `TigerDiscBuild({ keepStages: true })` (`buildRouting` and `buildStreets` into two trees). The queries are every query of `address-search.test.ts`, plus every 10th core of the v1 shard's `cores()`, each with house numbers at its range ends and midpoint. `searchAddress` on each disc returns:
    - the same count;
    - pairwise the same `streetLabel`, side, from/to and zip;
    - placed points within 6 m (`haversineMeters`).
  - `address-search.test.ts`: the existing COW HILL-style cases also pass on the street 1992 fixture ISO.
- [ ] **Step 2: Run them and see them fail**
  Run: `bun test scripts/atlas/tiger/address-parity.test.ts scripts/atlas/tiger/address-search.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement the route-worker wiring.**
- [ ] **Step 4: Run the tests and see them pass**
  Run: the same command. Expected: PASS.
- [ ] **Step 5: Commit** by path: `feat(atlas): address search on street discs; parity with v1`.

### Task 10: Drawing from the store (street worker)

**Files:**
- Create: `apps/atlas/street-draw.ts` (pure), `apps/atlas/street-worker.ts` (module worker), `apps/atlas/street-source.ts` (page client)
- Modify: `apps/atlas/data-source.ts`: `loadFromDisc` routes `meta.format === "street"` to `loadStreetDisc(base, meta, editionId)`, which returns today's tiled dataset shape with `tiled: StreetSource`.
- Modify: `apps/atlas/map-canvas.ts`:
  - the local `TiledSource` interface gains `batches?: readonly LineBatch[]`;
  - the road branch at `map-canvas.ts:782` strokes batches with the same `WMUL`, order and `layers.interstates`/`layers.highways` switches, through a new `batchPieces(b: LineBatch, W, H): number[][]` that mirrors `roadPieces` over µdeg.
- Test: `apps/atlas/street-draw.test.ts`, `apps/atlas/street-source.test.ts`

**Interfaces:**
- Consumes: Task 3 `openStreetStore`, `coalesceRuns`; Task 4 `openLines`, `LineBatch`; Task 7 `ROAD_MINZOOM`, `PLACE_MINZOOM`, `PlacesFile.landmarks`.
- Produces (`street-draw.ts`):
  - `drawPlan(z: number): { source: "none" | "lines" | "store"; level?: 0 | 1; classes: ("P" | "S" | "A" | "L" | "O")[] }`:
    - z < 4 → none;
    - 4–5 → lines level 0 [P]; 6–7 → lines level 0 [P, S]; 8–9 → lines level 1 [P, S, A];
    - ≥ 10 → store, classes whose `ROAD_MINZOOM ≤ z`.
  - `toleranceMicro(z: number): number`, equal to `0.5 × 360 / (256 × 2^z) × 1e6`.
  - `simplifyChain(coords: Int32Array, from: number, to: number, tol: number, out: number[]): void`: radial distance, then DP; the first and last points are always kept.
  - `batchTiles(tiles: TileGeometry[], classes: readonly StreetClass[], z: number, want: readonly string[]): LineBatch[]`. It maps class index → `drawClass(cls, cfcc)`.
  - `zoomFor(W: number, degSpan: number): number`, the same formula as `TiledSource.zoomFor` without the clamp.
- Produces (`street-worker.ts`), a protocol of plain values:
  - in: `{ type: "open"; streets: Blob; lines: Blob; places: Blob; classes: StreetClass[] }`;
  - in: `{ type: "view"; seq: number; box: [w, s, e, n] /* degrees */; z: number }`;
  - out: `{ type: "ready" }`;
  - out: `{ type: "roads"; seq: number; batches: LineBatch[]; landmarks: { lon: number; lat: number; name: string }[] }`, with `coords`/`starts` transferred, and landmarks only when z ≥ 7;
  - out: `{ type: "error"; seq: number; message: string }`.
  - Behaviour:
    - it reads `box` plus one ring of tiles west and south, plus visitors;
    - it coalesces with `coalesceRuns(…, 8)`;
    - it keeps an LRU of 4,096 decoded `TileGeometry`s and of simplified batches per (tile, z).
- Produces (`street-source.ts`): `class StreetSource`, which satisfies map-canvas's `TiledSource` (`refresh(W, H, unproject)`, `onLoad`, `signature`, `roads: []`, `cities`) plus `batches`, `dispose()`.
  - `refresh(W, H, unproject, margin)` asks for the screen box grown by the engine's build margin. That is the same `margin` fraction `map-canvas.ts` builds past the edges so pans reuse paths: pass it in; the local `TiledSource` interface gains the optional fourth parameter. Without the margin, a mid-pan frame at z 10–12 shows blank bands.
  - `refresh` posts a view only when (the grown box at 1/8-screen granularity, z) changed.
  - Answers older than the last posted `seq` are dropped.
  - `signature` is `` `${editionId}:${answeredSeq}` ``.
  - On worker `error`/`onerror` it terminates, respawns, re-opens and re-posts the last view.
  - `openStreetSource(files: { streets: Blob; lines: Blob; places: Blob; classes: StreetClass[] }, editionId: string, spawn?: () => WorkerLike): Promise<StreetSource>`, with `new Worker(new URL("./street-worker.ts", import.meta.url), { type: "module" })` as the default spawn.
  - **Lifetime owner:** `map-canvas.ts` calls `dispose()` on the old dataset's `tiled` when it stops showing it. That covers `adoptData` replacing the dataset (an edition switch, each Play beat, Compare's swap) and the engine's own teardown on app quit. `dispose()` terminates the worker, and later calls are no-ops. This is the one owner: no other module disposes it.

- [ ] **Step 1: Write the failing tests**
  - `street-draw.test.ts`:
    - "drawPlan(3/4/7/8/10/11)";
    - "simplifyChain keeps the ends and keeps every point at tol 0";
    - "a CT tile batch at z 10 has fewer points than at z 16, and the same chains";
    - "batchTiles drops drawn-only chains below z 11 and classes the rest by `drawClass`".
  - `street-source.test.ts`, with a fake worker:
    - "a stale seq is dropped";
    - "an answer after an edition switch (dispose) is ignored";
    - "worker death respawns, re-opens and re-posts the last view";
    - "refresh with an unchanged view posts nothing";
    - "the posted box is the screen grown by `margin` on every side";
    - "ten dataset swaps (Play) leave exactly one live fake worker; dispose twice is a no-op".
- [ ] **Step 2: Run them and see them fail**
  Run: `bun test apps/atlas/street-draw.test.ts apps/atlas/street-source.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the three modules, `loadStreetDisc` and the map-canvas batch branch.
- [ ] **Step 4: Run the tests and see them pass**
  Run: the Step 2 command plus `bun test apps/atlas/map-editions.test.ts apps/atlas/map-frame.test.ts apps/atlas/play.test.ts`. Expected: PASS.
- [ ] **Step 5: Run the gates**
  Run: `bun run lint && bun run format:check && bun run typecheck`. Expected: exit 0. The no-DOM program gate covers `street-*.ts`.
- [ ] **Step 6: Commit** by path: `feat(atlas): draw street discs from a worker-owned store`.

### Task 11: Visual parity, Compare/Play and performance (verification)

**Files:**
- Create: `scripts/e2e/atlas-street-shot.ts`. It is an agent-browser `eval` helper that installs a fixture ISO as an edition in-page, porting the install steps of `scripts/e2e/atlas-vintage-shot.mjs` (do not extend the Playwright script). It sets the view to `{ lon, lat, scale }`.
- Modify: `scripts/atlas/bench-atlas.mjs`: a `--fixture <path>` option overriding the `atlas-1992` fixture at line 241.

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Make a reference and a branch server**
  ```bash
  git worktree add $TMPDIR/pc-ref origin/main
  (cd $TMPDIR/pc-ref && python3 dev-server.py 8801)
  python3 dev-server.py 8802
  ```
  Run each server in the background. The dev servers and agent-browser may need an unsandboxed shell.
- [ ] **Step 2: Shoot the reference and branch renders**
  - Reference: on 8801 with `test-fixtures/atlas-1992-ct.iso`.
  - Branch: on 8802 with `test-fixtures/atlas-1992-ct-street.iso`.
  - Views: Hartford (−72.685, 41.765) at z 4, 6, 8, 10, 12, 14 and `scale` 60,000. Rural Wyoming uses a locally built WY 2006 pair (controller step if the mirror is absent).
  - Renderers: both the DOM and `?renderer=skia` (SwiftShader flags from CLAUDE.md on a GPU-less host).
  - URL: `?user=Tester&saver=0&welcome=0`.
  - One worktree-scoped session per server, the same viewport (1280×800), screenshots to `$TMPDIR/atlas-parity/`.
- [ ] **Step 3: Compare and check each render**
  - Compare each pair with `node scripts/visual/png-diff.mjs` and read every PNG.
  - Checklist per shot:
    - roads present at that zoom's classes;
    - stroke widths and order (P over S over A);
    - landmarks from z 7;
    - no seams at tile edges;
    - no gaps where chains cross tile or bucket edges;
    - lines still meet at junctions.
  - Differences limited to sub-pixel simplification at z 8–9 are acceptable (spec Risks). Anything else is a defect for its task.
- [ ] **Step 3b: Check mid-pan frames and the old fixture**
  - Mid-pan: at Hartford z 11 and z 12 on the street disc, start a CDP drag of 40% of the width, screenshot mid-drag, and check for blank bands at the leading edge.
  - Old fixture, branch vs reference: render `test-fixtures/atlas-1992-ct.iso` on 8802 at the same views; `png-diff` against 8801 must report 0 differing pixels (DOM renderer).
- [ ] **Step 4: Check Compare and Play**
  - Install the street 1992 fixture and the pmtiles 1992 fixture as two editions (rename one id in the eval).
  - Plan Middletown → Old Saybrook.
  - Run Play and the side-by-side Compare view, screenshotting each year.
  - Confirm the route draws and the itinerary matches on both.
- [ ] **Step 5: Measure performance**
  ```bash
  bun scripts/atlas/bench-atlas.mjs --url http://localhost:8801 --out "$TMPDIR/bench-ref.json"
  bun scripts/atlas/bench-atlas.mjs --url http://localhost:8802 --fixture /test-fixtures/atlas-1992-ct-street.iso --out "$TMPDIR/bench-street.json"
  ```
  - Expected: the z 10 pan sweep's main-thread draw p95 and long-task count are no worse than the reference.
  - Expected: `yoreFrameClock.dump()` shows no stall ≥ 250 ms with `longestTask ≈ gap` (`.claude/rules/freeze-diagnosis.md`).
  - Record the environment line with the numbers.
- [ ] **Step 6: Tidy up and commit**
  - Close the sessions, stop both servers by PID, and run `git worktree remove $TMPDIR/pc-ref`.
  - Commit the helper and the bench option by path: `test(atlas): street-disc visual parity and bench fixture option`.
  - Surface the before/after screenshots to Eric and attach them to the PR with `gh --attach`.

## Not tasks: controller and owner steps

- **Phase 4 national builds (controller).** Build `--year 1992|2000|2006 --states all --mirror …` in the street format, inside `docker run --platform linux/arm64 --memory=4500m --memory-swap=4500m` as `disc-packages.md` requires. For each:
  - run `bun scripts/atlas/tiger/part-bracket.ts <iso>.json`;
  - record the cgroup `anon` peak;
  - run `oracle-iso.ts` and `stitch-timing.ts` against the published pmtiles disc.
  For 2006, choose the levers from ruling 1 against `CD_BYTES`. Each lever is its own follow-up plan.
- **Phase 5 publish (owner).** One year at a time, each with Eric's go-ahead. Once all three are live:
  - delete the pmtiles TIGER path, `local.bin`, `graph-geom.bin`, address v1, the legacy fixture and pins, and `--format pmtiles`;
  - rename the street fixtures to the old names.
- **Out of scope:** street lettering (ruling 4), the progressive route preview (Conflict 11) and the `.claude/rules/disc-packages.md` "TIGER disc layout" rewrite. The rewrite lands with Phase 5, when the old layout leaves.
