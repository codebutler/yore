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

/** Tables as Page holds them (pasted or loaded: Page has no table command):
 * a header row, columns sized by their content, a cell that must wrap, a cell
 * of several paragraphs and an empty cell. */
export const PAGE_TABLES_FIXTURE =
  "<p>Before</p><table><tbody><tr><th>Head</th><th>Two</th></tr>" +
  "<tr><td>a</td><td>b cell</td></tr></tbody></table>" +
  "<table><tbody><tr><td>Short</td><td>A much longer cell whose text has to wrap because the " +
  "table cannot fit every column at its widest in the editor, so the columns share the room " +
  "out by their content.</td><td><p>Para one</p><p>Para two</p></td></tr>" +
  "<tr><td></td><td>x</td><td>Last</td></tr></tbody></table><p>After</p>";

export const PAGE_TABLES_PROBES = [
  "Before",
  "Head",
  "Two",
  "b cell",
  "Short",
  "A much",
  "share",
  "Para one",
  "Para two",
  "Last",
  "After",
] as const;

/** Page's two kinds of embedded art inline: a FancyText (style 1, as
 * `renderFancyTextMarkup("Hi", 1)` writes it) and a Clipart file. */
export const PAGE_OBJECTS_FIXTURE =
  '<p>Text <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90" width="160" height="90" ' +
  'class="fancytext" data-style="1" data-text="Hi" style="display: inline-block; vertical-align: ' +
  'middle; cursor: var(--cursor-pointer); user-select: none;"><text x="80" y="64.8" ' +
  'text-anchor="middle" font-family="Impact, Haettenschweiler, sans-serif" font-size="60" ' +
  'font-weight="900" fill="#cc1f1f" stroke="#3a0000" stroke-width="1.5" paint-order="stroke">Hi' +
  '</text></svg> after <img src="img/clipart/cat.svg" alt="Cat" class="clipart" ' +
  'data-clipart-id="cat"> end</p><p>Next line</p>';

/** Floated objects as Page's object bar lays them out: a Clipart floated
 * left at a paragraph's start and a FancyText floated right mid-paragraph,
 * with enough text to wrap beside both and run on below them. */
export const PAGE_FLOATS_FIXTURE =
  '<p><img src="img/clipart/cat.svg" alt="Cat" class="clipart" data-clipart-id="cat" ' +
  'style="float: left; margin: 0px 12px 8px 0px;">The cat sits to the left of this paragraph, ' +
  "and its lines are shortened beside it until they pass below the picture, where they run " +
  "the whole width of the page again. More words follow so the paragraph wraps several times " +
  'beside the art. <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90" width="160" ' +
  'height="90" class="fancytext" data-style="1" data-text="Hi" style="display: inline-block; ' +
  "vertical-align: middle; cursor: var(--cursor-pointer); user-select: none; float: right; " +
  'margin: 0px 0px 8px 12px;"><text x="80" y="64.8" text-anchor="middle" font-family="Impact, ' +
  'Haettenschweiler, sans-serif" font-size="60" font-weight="900" fill="#cc1f1f" ' +
  'stroke="#3a0000" stroke-width="1.5" paint-order="stroke">Hi</text></svg>And the FancyText ' +
  "floats right, from the line its anchor is on, so these words wrap between the two of them " +
  "for a while and then beside it alone.</p><p>A second paragraph also wraps beside a float " +
  "that reaches down into it.</p><p>Last</p>";

export const PAGE_FLOATS_PROBES = [
  "The cat",
  "whole",
  "More",
  "And the",
  "wrap",
  "alone",
  "A second",
  "reaches",
  "Last",
] as const;

/** What Page's exports read (the node tree, Markdown, styled blocks and
 * standalone HTML): theme and concrete colours, a highlight, marks, a link,
 * a list, a quote, code, a table and both kinds of embedded art. */
export const PAGE_EXPORT_FIXTURE =
  "<h2>Export</h2>" +
  '<p>Plain <b>bold</b> <i>it</i> <u>u</u> <s>s</s> x<sup>2</sup> <a href="https://example.com/">link</a> ' +
  `<span data-yore-text-color='{"token":"accent","opacity":1}'>accent</span> ` +
  `<span data-yore-text-color='{"rgb":[51,102,153],"opacity":1}'>blue</span> ` +
  '<span style="background-color: yellow">mark</span></p>' +
  "<ul><li>one</li><li>two</li></ul><blockquote>quoted</blockquote><pre>code  kept</pre>" +
  "<table><tbody><tr><th>H1</th><th>H2</th></tr><tr><td>a</td><td>b</td></tr></tbody></table>" +
  '<p>Art <img src="img/clipart/cat.svg" alt="Cat" class="clipart" data-clipart-id="cat"> end</p>';

/** The print journey's document: a heading and 80 paragraphs, three letter
 *  pages when browser Page prints it (`docs/repros/page-print.mjs`). */
export const PAGE_PRINT_FIXTURE =
  "<h1>Printed</h1>" +
  Array.from({ length: 80 }, (_, index) => `<p>Paragraph ${index + 1} of the printed document.</p>`).join(
    "",
  );
export const PAGE_PRINT_BROWSER_PAGES = 3;
