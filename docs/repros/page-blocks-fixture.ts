// One Page document with every block type and inline mark Page can make,
// loaded identically by the browser repro (docs/repros/page-blocks.mjs) and
// the Skia journey (scripts/native/page-blocks-gpu.test.ts), so their
// screenshots compare side by side.
export const PAGE_BLOCKS_FIXTURE =
  '<h1>Blocks</h1><p style="text-align:center">Centered line</p>' +
  '<p style="text-align:right">Right line</p>' +
  "<ul><li>One</li><li>Two<ul><li>Nested</li><li>Nested two<ul><li>Deep</li></ul></li></ul></li></ul>" +
  "<ol><li>First</li><li>Second<ol><li>Inner</li></ol></li></ol>" +
  "<blockquote>A quoted line</blockquote><pre>code  line\n  second</pre><hr>" +
  '<p><u>under</u> <s>strike</s> x<sub>2</sub> x<sup>2</sup> <a href="https://example.com">link</a> ' +
  '<span style="background-color: yellow">hi</span></p>' +
  '<p style="margin-left: 40px">Indented paragraph</p><p>After</p>';

/** The text each geometry probe measures: the caret's place at its second
 * character, relative to the editor's content box, in both renderers. */
export const PAGE_BLOCKS_PROBES = [
  "Blocks",
  "Centered",
  "Right",
  "One",
  "Nested two",
  "Deep",
  "Second",
  "Inner",
  "A quoted",
  "code",
  "second",
  "under",
  "2 x",
  "link",
  "hi",
  "Indented",
  "After",
] as const;
