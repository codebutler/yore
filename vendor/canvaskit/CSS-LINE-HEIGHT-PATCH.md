# CSS paragraph metrics source patch

`patches/css-line-height.patch` applies to the Skia commit recorded in
`manifest.json`. Native Skia and CanvasKit must use the same patch. This is a
readable source patch; neither the generated loader nor WASM is hand-edited.
Skia is BSD-3-Clause; the upstream license is retained in `LICENSE`.

## Why the patch exists

SkParagraph's default line metrics serve a different layout policy from CSS:
line heights round to integers, an explicit zero height loses its override
identity during shaping, and run grouping can merge a natural height with an
explicit multiplier of one. In rich documents these produce fractional-height
loss, incorrect zero-height spans, and geometry that changes when adjacent
styles are reversed.

The patch retains the height-override bit through shaping and includes it and
half-leading in style/cache identity. The CSS strut policy rounds primary font
ascent/descent, assigns floored half-leading to ascent and the remainder to
descent, and preserves fractional line height when a strut supplies minimum
metrics. `cssLineHeight` supplies an absolute resolved CSS height; `cssMetrics`
also opts a natural-height strut into the CSS policy. Callers without either
opt-in retain SkParagraph's default metric policy. Ellipsis and soft-hyphen
shaping carry the paragraph owner and height-override bit into their synthetic
runs; genuinely ownerless runs keep the default policy.

The patch also adds `ParagraphStyle::allowEmergencyWrap` (default true, the
upstream behavior). SkParagraph's line breaker otherwise cuts a word that is
wider than the line wherever the line runs out; CSS `overflow-wrap: normal`
keeps it whole and lets it overflow until the next legal Unicode break.
False skips `TextWrapper::lookAhead`'s emergency cut when no word precedes the
cluster on the line (placeholders still break). CanvasKit exposes it as
`ParagraphStyle.allowEmergencyWrap`; the native binding as an optional
paragraph-record value. Callers that never set it keep the default policy.
`sdk/platform/native/skia/ffi.test.ts` compares native and CanvasKit rows and
carets for cases measured in Chromium.

Under the same CSS policy opt-in, the patch also removes two of
SkParagraph's departures from CSS geometry. `TextLine` shifts every line
right by half the paragraph's letter spacing (a Flutter compatibility shift
upstream marks "must be removed"); CSS starts a line at the content edge, so
a CSS-policy paragraph skips it (0.21px at Page's inherited 0.42px). And
`Run::calculateMetrics` adds a run's baseline shift to its corrected
ascent/descent while `correctAscent()`/`correctDescent()` add it again, so a
line holding a sub- or superscript was taller than CSS makes it (36.5px
against Chromium's 26.95px in Page's fixture); a CSS-policy run counts the
shift once. Callers without the opt-in keep both upstream behaviours.
`sdk/platform/native/skia/rich-profile-blocks.test.ts` holds Page's caret
probes, the sub/superscript line included, to Chromium's within 0.5px, and
`rich-editing-geometry.test.ts` the first caret to the content edge.

## Rebuild and verification

Use `build-source.sh <clean-pinned-skia-checkout>` for the browser artifacts.
It checks the source/SDK pins, applies the patch and uses the immutable
Emscripten image recorded in `manifest.json`. The generated loader, WASM,
declarations and manifest are refreshed together. A dependency update must
review and update the expected output hashes in `write-source-manifest.mjs`;
a normal rebuild verifies those hashes rather than blessing arbitrary output.

Native source outputs are separately pinned in `../skia/manifest.json`.
Follow `../skia/SOURCE.md` to rebuild and verify an isolated native cache, then
link the native FFI against those verified archives. Do not rewrite unrelated
user caches or reuse a stale verification manifest.

`docs/repros/rich-inline-run-order.mjs` measures browser inline geometry using
the bundled Monaspace font. The direct native probe is
`scripts/native/probe-rich-line-metrics.ts`; the actual native regression lives
in `sdk/platform/native/skia/paragraph-jobs.test.ts`. It covers natural and
explicit parent heights, zero and fractional child heights, both adjacent-run
orders and resource retirement. These measurements are paragraph evidence,
not native window, physical keyboard or IME acceptance.

Bun's package patching cannot replace this compiled WASM behavior. Rebuilding
both backends from the same patched source is required; changing only the
TypeScript wrapper would leave the shaping/cache defect in place.
