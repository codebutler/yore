# Shared rich-text editing and native Page

## Goal

Copied verbatim from Eric's goal (2026-10-07). Progress against each box is
tracked in "Goal progress" at the end of this file.

# GOAL: Page on the Skia renderer at 100% parity with Page in the browser

Set by Eric, 2026-10-07. One Page app, one `RichTextEditor` widget, one shared
editing owner; the Skia renderer is a full realization of it. "Done" means a
user cannot tell which renderer they are in, apart from pixels within the
measured text-layout tolerance.

## Definition of done (every box must be checked, with evidence)

1. **Nothing refused.** Skia admission refuses nothing Page can produce:
   paragraphs, H1–H6, ordered/unordered/nested lists, blockquote, pre/code,
   tables, horizontal rules, alignment and indentation, links, underline,
   strikethrough, sub/superscript, every inline font/size/colour/highlight,
   and every embed (images, FancyText, Clipart). `docs/native-rich-text-editing.md`
   lists no remaining refusals.
2. **Full native editing.** Typing, IME composition, Backspace/Delete, Enter
   and Shift+Enter, Tab in lists/tables; mouse click, drag, double/triple click,
   Shift+click; keyboard navigation incl. word/line/document; clipboard copy,
   cut and paste (plain + rich, sanitized); undo/redo; find and replace with
   highlighting; link insert/edit/open; embed insert/select/resize/delete;
   drag and drop of text and files.
3. **Every Page command and export** works natively: Markdown, HTML, PDF,
   Print, word/character counts, document-window menu, versions/revert,
   drafts, rename-follow, close prompts.
4. **Collaboration** (YoreLink share/join) works with a Skia-renderer Page as
   host and as peer, interoperating with a browser Page.
5. **Accessibility** tree exposed natively; the 0.21px letter-spacing SkParagraph
   patch landed (fork-first per vendoring rules).
6. **Known bugs fixed:** browser status-bar word/char count mismatch (20/140 vs
   23/146 — check main first); Skia toolbar dropdown carets drawn over labels.
7. **Verified in both renderers:** every `docs/repros/page-*.mjs` journey runs
   against the browser and the native desktop; native GPU journeys cover typing,
   IME, selection, clipboard, find, embeds, export and share; side-by-side
   screenshots for every block type in light and dark.
8. **Shipped:** each step is its own PR with CI green, review threads resolved,
   blog post per CLAUDE.md, merged to main.
9. **Eric's rulings (2026-10-13), done as steps:**
   - **Native Print opens the macOS print dialog.** Render the print document
     to PDF (reuse the export path) and hand it to the macOS print panel
     through a host print seam that the native host binds; the browser host
     keeps `window.print`. No app-specific code.
   - **Foreign paste is normalized, not refused.** Map pasted HTML into
     Page's vocabulary in shared code for both renderers (keep bold, italic,
     underline, links, lists, headings, tables and the colours Page
     supports; drop unknown styles, classes and tags), and admit tables with
     colspan/rowspan (the spreadsheet case).
   - **The SkParagraph fix is a shared patch** (the 0.21px letter-spacing
     shift and the doubled baseline shift): add it to the existing
     `vendor/canvaskit/patches` set so native Skia and browser canvas mode
     stay identical, and rebuild both (`vendor/skia/SOURCE.md`,
     `.claude/rules/vendoring.md`).
   - **File drag is a generic drop contract** on both renderers: any window
     can accept dragged VFS files (Filer → window, native included). Page
     turns a dropped image into an inline image object and any other file
     into a link.
     *Change to the plan (accepted 2026-10-14):* a dropped file's link is a
     `file:` URL that **shows** the file in Filer (its folder's window, the
     file selected) rather than opening it with its default app. A link can
     come from anyone's document, so following one never runs what it names
     (an app, a droplet); the user opens the file from Filer.
   - **Native WebRTC for collaboration:** vendor libdatachannel and bind it
     with Bun FFI behind the `RTCPeerConnection`-shaped seam Trystero uses
     (Bun-first, no Node APIs or Node FFI, no upstream contact). Then
     YoreLink share/join works with a native Page as host and as peer,
     interoperating with a browser Page.
   - **Native accessibility:** an NSAccessibility bridge over FFI exposing
     the retained tree's semantics (roles, names, values, focus, text
     ranges) for the whole desktop, not only Page; verified with
     VoiceOver-style AX queries in tests.

Physical keyboard/mouse/IME verification on real hardware is the one item
that may be listed as "for Eric to confirm" — everything else is proven with
SDL-level events in tests.

## Already decided

- Keep #1488's shared file-opener change (failed opens show "Can't open"
  instead of the crash screen) — Eric did not veto it.
- No native-only app or code path in `apps/page`; no app-specific branches
  below the app; Bun-first; `sdk/platform/vendors/` CSS/DOM untouched.

## Inventory

This is the implementation inventory for the authorized stacked follow-on to
[Text #1400](https://github.com/codebutler/pc/pull/1400). It is not a completion
report or a claim that native Page works. The master native epic #1264 remains
open. The code-editor PR still has physical input/accessibility acceptance and
explicit host-service gaps; this document does not mark those complete.

## Current owners, inspected at c54835c5a

- `sdk/gui/internal/widgets/rich-text-editor.ts` is the existing semantic widget.
  Its commands cross the retained rich-text port; it is not a document owner.
- `sdk/platform/renderer/rich-text-contract.ts` defines the closed commands,
  events, selection offsets, formatting, links, embeds and export results.
- `sdk/platform/renderer/dom/rich-text.ts` currently owns browser contenteditable,
  selection, composition, clipboard, native history and execCommand formatting.
  Every HTML entry point uses its mandatory sanitization policy.
- `sdk/platform/text-offsets.ts` already provides browser-free offset traversal.
  Positions are UTF-16 offsets: text nodes contribute text, BR contributes LF,
  block endings contribute a deduplicated LF, and recognized embeds contribute
  one object-replacement character. These offsets never index serialized HTML.
- `sdk/platform/renderer/dom/rich-text-document.ts` converts styled blocks to/from
  DOM. It is a useful import/export projection, not a lossless Page model: the
  block union omits FancyText/Clipart and does not encode all formatting commands.
- `apps/page/driver.ts` owns persistence and an HTML-snapshot history (100 entries,
  500 ms coalescing); history is disabled while sharing. Its load path currently
  turns read errors into an empty document. Its save path catches and notifies
  errors without rejecting to the caller. Both conflict with the requested
  exact failure and awaited-close guarantees and require explicit repair.
- Page collaboration reads and writes HTML snapshots. It must keep its existing
  authority until a separately verified migration; Text's Y.Text binding cannot
  simply be applied to markup without changing collaborative semantics.

## Required behavior

The existing widget/application contract is the scope, not a new minimal editor:

- Exact source identity and no-op open/save behavior; drafts, promotion, rename,
  move, duplicate, recents, save failure, close, quit and fresh-process reopen.
- Directional selections, caret navigation, pointer selection, selection reveal,
  Unicode/graphemes, clipboard and rich/plain paste, IME provisional state and
  cancellation, read-only policy and stale-owner rejection.
- Bold, italic, underline, strike, sub/superscript, font family/size, live theme
  colors, headings/paragraphs, alignment, ordered/unordered lists, nesting,
  indent/outdent, quote/code/rule/table import/export and structural edits.
- Links, URL policy, link editing and context menu. FancyText and Clipart remain
  atomic and keep their existing attributes, layout and session-only identities.
- Find/highlights/replacement; selected text versus offset text versus rendered
  plain text; status counts and awareness; named undo/redo and selection restore.
- Existing paste/input/selection/context/embedding callbacks with original
  mutation provenance. Programmatic replacement must not masquerade as typing.
- Standalone HTML and PDF export, speech, sharing and version history accounted
  for through existing services. Unavailable host services stay explicit.
- Browser behavior comparison, native GPU realization, input/accessibility
  semantics, awaited geometry/worker retirement and identifiable failures.

## Architecture decisions

Keep `RichTextEditor`, the retained port, the shared Page controller and document
window flow. Do not add a native-only app or a second shell. Both DOM and Skia
must consume the same rich document transactions; contenteditable/execCommand
cannot remain a competing document authority after replacement.

Use an ordered rich document tree with text leaves, block structure, inline
marks/links and atomic embed leaves. Preserve permitted source attributes and
embed payloads. Keep HTML as a codec at the persistence/clipboard boundary;
never edit markup by indexing the flattened string. Preserve the original
serialized body for unchanged documents; an actual edit serializes the shared
model through the same validated codec on both hosts. Sanitization remains
mandatory for every incoming HTML path, including remote replacement and paste.
The parser/policy must be shared and DOM-free; dependency selection and vendoring
remain an explicit implementation decision, with license and malformed-HTML
compatibility checked before adoption.

Reuse the existing offset traversal as the compatibility oracle. Model edits
must map offsets to structural positions and back, including block boundaries
and atomic embeds. A StyledDocument is a projection for interoperability, not
the authority; converting Page through it would silently discard information.

Reuse the shared editing lifetime/replacement protocol, input queue ownership,
clipboard services, geometry admission and host navigation intentions. Share
low-level text primitives where they fit, while rich structural transactions
own formatting, split/join/list operations and their inverse history. Do not
maintain an independent flat-text buffer that can drift from the rich tree.
Provisional composition remains separate from committed document and history.

DOM renders model state and supplies geometry/input. Native renders styled
paragraphs and atomic embeds through existing Skia/Metal and retained layout,
using the same transactions. Native rendering admission must cover the entire
configured document, including edits after mount; silently dropping unknown
formatting or embeds is not acceptable.

## Implementation sequence and evidence

1. Freeze representative existing Page fixtures and compare the HTML codec,
   sanitization, offset map, embeds and no-op round trips against the browser.
   Add the shared rich document/transaction owner before enabling native Page.
2. Route retained rich-text commands through that owner. Migrate Page history and
   persistence to exact awaited receipts with original failures preserved.
3. Replace browser edit authority and verify the existing Page journeys against
   a known-good revision with pinned agent-browser and complete screenshots.
4. Realize the same document on Skia, then exercise actual native open, format,
   type, IME queue, paste, undo, save, close and fresh-process reopen. Cover
   structural boundaries and embed identity, not just a painted paragraph.
5. Open the stacked codebutler PR with same-PR blog, four gates and gh-attached
   screenshots. Record synthetic/OS-queued evidence separately from physical
   HID/IME/VoiceOver acceptance. Do not merge without authorization.

The upstream wasm-editor investigation remains relevant for separating rich
model, offset mapping and rendering. No upstream code is adopted: the inspected
package did not establish a reuse license, and its WAT buffer/serialization is
not the existing Yore document contract. TypeScript remains the chosen language.

## Initial codec implementation

The stacked worktree is `/private/tmp/pc-native-rich-text`, branch
`feat/native-rich-text`, based on Text `46a5694f8`. No Page rendering admission
has changed. The initial shared codec lives in `sdk/gui/internal/rich-text/html.ts`
and requires a policy on every parse. It projects immutable structural nodes
into the existing offset space and retains HTML/SVG namespaces and attributes.

New intentional dependency: parse5 8.0.0 (MIT), package source commit
`f99c093156d2ac3f5f7a8a169c8b39b4a230be67`, plus entities 6.0.0. Both are exactly
pinned in the shared vendor manifest and bundled only into the new
`vendor/html-parser/` through `bash vendor/build.sh html-parser`. Existing vendor
outputs and sdk/platform/vendors remain untouched. The source parser and default
tree adapter were inspected; package fragment parsing is context-sensitive,
so structural serialization uses a DIV context. Source imports use document-body
parsing, matching the existing host's DOMParser path (see correction below).

Seven real Chromium comparisons match fragment serialization for malformed
formatting, table repair, SVG/viewBox, lists, entities/theme styles and comments.
Pure tests cover policy removal, attribute order of sanitization and atomic
embed offsets. This is initial codec evidence, not complete sanitization,
large-input/worker performance or a finished rich editor. Structural editing,
browser authority migration and native layout remain implementation work.
Structural serialization and initial transactions are described below.

## Structural transaction layer

`rich-text/document.ts` now holds immutable document snapshots and atomic,
revision-checked transactions for text leaves, attributes and child splices.
Steps address structural paths in the result of preceding steps. The shared
serializer applies the required ingress policy without reparsing live edits;
selection validation uses that admitted tree and the existing embed-aware offset
map. A failed step, policy callback or selection check leaves the previous state
and history intact. Directional selections use the existing editing selection
contract; host lifetime admission remains the existing session protocol's job.

The original source string is retained separately from admitted render markup.
Selection movement and serialization-equivalent edits preserve it; undo restores
it with the prior selection. This does not yet establish byte-preserving VFS
integration (encoding and file identity remain the document-window owner's
responsibility). Named undo/redo retains 100 transactions, matching Page's current
history depth. Selection movement preserves redo; a new document edit clears it.

The codec now serializes structural changes, including foreign attribute
namespaces, comments and inert template content, with explicit invalid-name
errors. These modules are still unconnected to Page. Host integration, worker
ownership for large parsing, offset-range-to-structural commands, composition,
formatting and embed identity remain required before replacement can ship.


A subsequent source audit corrected the initial fragment-only assumption: the
existing renderer's `parse()` uses DOMParser's document body, not DIV.innerHTML.
Source import now uses parse5 document parsing and extracts only body children;
structural serialization still uses a DIV fragment. The policy's dropElement
callback receives uppercase HTML names and exact foreign names, matching the
existing callback contract (notably the IMG clipart-source check). Initial DIV
comparisons alone did not establish this import compatibility.

Ten real Chromium DOMParser/body comparisons now match, including head metadata,
outside comments, malformed formatting/tables, SVG, lists, templates and noscript.
The noscript case exposed the parser's default scripting mode; both codec modes
now explicitly parse inert content, matching DOMParser's disabled scripting. This
comparison uses the pinned agent-browser session after reload, not a cached module.
The focused model/codec suite passes 16 tests with 60 assertions.

After these changes all four local gates pass: lint, format check, configured
typecheck, and the full test command (6,928 pass, 45 conditional skips, 0 failures;
151,514 assertions across 816 files). This is model/codec evidence; no new native
Page, physical input or visual-rendering acceptance is claimed.

## Offset-range surgery

`rich-text/range.ts` maps retained offset ranges to structural boundaries before
replacement. It reproduces the existing programmatic Range delete/insert behavior:
partial mark/block ancestors survive, fully selected nodes disappear, and an
atomic embed is never edited through its payload. Structural ordering accounts
for comments and empty elements that contribute no offset text. Plain paste
normalizes CRLF/CR and emits BR nodes; literal range replacement keeps literal
text. Input snapshots remain untouched, and the result can publish as one named
structural history transaction.

`docs/repros/rich-text-range.mjs` is a durable browser-only comparison. Through
pinned agent-browser, its 1,224 cases match Chromium's detached Range operations
for exact child-tree structure, serialized markup and caret offsets. Fixtures
cover inline marks, paragraphs, nested lists/quotes, tables, empty containers,
comments, explicit breaks, SVG/image embeds and mixed Unicode. The direct unit
suite adds seven tests (28 assertions), including transaction/undo and invalid
range rejection. This is semantic parity evidence, not rendered editing or
physical input acceptance.

The helper's caret addresses its returned tree. Callers that subsequently repair
an invalid HTML structure must map that caret through repair; they cannot reuse
it blindly. This matters for table-boundary insertions, where HTML parsing can
move text outside the table. The command integration below avoids such reparsing
for in-memory edits, matching browser Range behavior. Keyboard block joining,
paste provenance and session/host command wiring remain pending.

Range increment gates pass: lint, format check, configured typecheck, and full
suite (6,935 pass, 45 conditional skips, 0 failures; 151,542 assertions across
817 files). No runtime Page admission changed in this increment.

## Semantic inline marks

`rich-text/marks.ts` applies/removes the six semantic HTML marks: bold, italic,
underline, strikethrough, subscript and superscript. Partial removal splits the
mark's inline ancestry while retaining nested links and other marks; authored
attributes survive on a SPAN where needed, and split segments do not duplicate
an authored ID. Blocks and recognized atomic embeds remain intact. Subscript and
superscript exclude one another only over the selected text. No-op operations
retain the input tree. The existing transaction layer supplies selection/history.

Nine focused tests (43 assertions) cover these operations, undo integration and
atomic-only opposite-mark removal. Imported inline wrappers around whole blocks
can be removed when fully selected; partial removal currently rejects explicitly
until block normalization is implemented, rather than splitting the paragraph.
`docs/repros/rich-text-marks.mjs`, run through pinned agent-browser, compares
computed per-character formatting with the current Chromium command engine:
144 comparisons pass across all six marks, applying/removing full and partial
ranges, nested emphasis and links. It restores the prior browser focus/selection.
This is a semantic style probe, not a native rendering or physical-input test.

This operation intentionally addresses semantic tags, not CSS-derived effective
formatting. Imported style declarations, command-state queries, typing marks at a
collapsed caret, colors/fonts, block/list commands and host wiring remain work.
The operation must not be exposed as a complete toolbar command until those
inputs are resolved by the shared rich-text command/session owner.

Semantic-mark increment gates pass: lint, format check, configured typecheck,
and full suite (6,944 pass, 45 conditional skips, 0 failures; 151,585 assertions
across 818 files). Text PR #1400 at `71e18e945` also has successful format,
shared checks, deploy, host-drivers and guest-services checks after its E2E
readiness correction. It remains a draft and has not been merged.

## Shared import policy

The existing word-processor policy now lives in the DOM-free
`renderer/rich-text-policy.ts`, with its type in the retained rich-text contract.
The browser recipe consumes that implementation; the shared codec uses the same
type. This is an ownership move with unchanged link/clipart rules, not a new
sanitization allowlist. Existing browser type imports retain their HtmlPolicy
alias. Custom link decisions still belong to the supplied callback, and callback
failures propagate with their original error identity.

A real mounted RichTextSurface comparison against Text `71e18e945` matches six
fixtures exactly for admitted HTML, offset text, lengths and custom-link calls.
Fixtures include rejected script/event/JavaScript URLs, accepted custom/HTTPS
links, permitted and rejected clipart sources, live-color markup, FancyText and
head metadata. Codec integration tests also exercise these rules and exact
callback failure identity. Page editing authority is otherwise unchanged.

The actual Page window was also opened on both revisions at 1280×900. Complete
screenshots were inspected: document chrome, both formatting toolbars, editor
body, status counts and draft path match (caret blink/taskbar state differ).
Local captures: `/private/tmp/yore-rich-policy-page-before.png` and
`/private/tmp/yore-rich-policy-page-after.png`; attach with gh when the rich PR
is ready, never public R2. All four gates pass: 6,946 tests, 45 conditional skips,
0 failures, 151,588 assertions across 818 files. Native Page is still unsupported.

## Inline style syntax and priority

The existing DOM styled-block projection cannot be the formatting authority: it
recognizes some positive styles but does not handle every reset, priority or
inherited value. `renderer/rich-text-style.ts` now parses persisted style
attributes into ordered declarations, preserves custom-property case, and
selects declarations by importance/source order. Invalid declarations cannot
hide an earlier valid value. A winning unexpanded shorthand (including `all`)
or a context-dependent value returns an explicit unresolved result. No caller
may interpret that as the default font or an inactive toolbar mark.

New isolated dependency: CSS Tree 3.2.1, MIT, source commit
`8a6caba481be4cae4b0e8690af643ff8e59271f2`, with exact mdn-data 2.27.1 (CC0-1.0)
and source-map-js 1.2.1 (BSD-3-Clause) pins. Its declaration parser, identifier
utilities, lexer and licenses were inspected. The bundle is generated only in
`vendor/css-parser/` by `bash vendor/build.sh css-parser` (273,646 bytes), with
combined licenses and generated provenance. Existing bundles and deferred
`sdk/platform/vendors/` code remain untouched. This parses document content;
it does not move toolkit CSS into shared application code or add a CSS renderer.
Source: [CSS Tree](https://github.com/csstree/csstree/tree/8a6caba481be4cae4b0e8690af643ff8e59271f2).

Evaluation found two gaps in using the upstream grammar result directly: escaped
keywords require identifier canonicalization, and font oblique angles need a
range check. The shared adapter handles those; variables/context expressions
remain unresolved (the upstream matcher explicitly does not resolve var()).
Seven pure tests (19 assertions) and the pinned-browser probe
`docs/repros/rich-text-style.mjs` cover the boundary. Its 22 CSSOM comparisons
match for focused rich-text values, escapes, invalid values and priority. This
is not a claim of complete CSS computed-value compatibility. Inheritance,
shorthand expansion, theme variables, formatting-state queries and command
mutation still require the shared rich document integration.

Style syntax increment gates pass: lint, format check, configured typecheck, and
full suite (6,953 pass, 45 conditional skips, 0 failures; 151,607 assertions
across 819 files). The final rebuilt module also passes all 22 browser syntax/
priority comparisons. No Page input or native rendering admission changed.

## Inherited font emphasis

`rich-text/font-state.ts` now projects font weight and style into the existing
UTF-16 offset space from the shared document tree. Semantic tag defaults, the
word-processor blockquote rule and inline declarations are distinct inputs.
Inline `normal`, global reset keywords, importance and font shorthand resets
therefore do not leave stale bold/italic state. `font` components are expanded
using parser grammar roles rather than splitting on whitespace (quoted families,
commas, oblique angles and line-height remain well-formed). System font shorthands
and context expressions still propagate explicit unknown values.

Relative weights were measured in Chromium, including endpoints below 100 and
above 900. `lighter` and `bolder` preserve those endpoint values where appropriate.
Recognized atomic embeds are excluded from text runs; block separators and
Unicode offsets retain the existing document offset contract. Seven focused
tests (31 assertions) cover this projection and shorthand/inheritance semantics.
`docs/repros/rich-text-font-state.mjs` compares per-character values with the
mounted legacy browser surface: all 24 fixtures match. This is weight/style
projection, not complete computed CSS, selection-format query semantics or
native paragraph admission. Those remain integration work, along with remaining
format properties and editing commands.

The platform style module owns persisted style interpretation and element font
defaults; the GUI document projection only traverses offsets and consumes those
resolved values. The retained boundary gate passes without a budget change.
After that ownership correction, all 24 browser comparisons pass on a fresh
reload and all four gates pass: 6,960 tests, 45 conditional skips, 0 failures,
151,638 assertions across 820 files. This is model/browser evidence, not native
Page or physical IME acceptance.

## Page persistence ownership

Page now serializes captured save snapshots, retains write failure identity for
awaiting callers, and retries a failed save on a later request. Background blur/
autosave handlers report their failures; document close awaits the save before
detachment. Quit waits for all document writes to settle before rethrowing the
first failure. Initial read failures no longer replace content with an empty
document, and an unsuccessful initial load cannot enqueue an empty save.
An unchanged admitted HTML projection skips writing the original source. This
does not yet restore original source spelling after edits followed by undo;
that remains part of the shared rich-document authority integration.

The two queue tests exercise pending-write ordering, duplicate suppression and
exact error identity/retry. `docs/repros/page-persistence.mjs` exercises real
browser VFS open/save/close/reopen with Unicode content and inode identity. At
Text 71e18e945 the unchanged-save check fails (original HTML is normalized);
with this increment all six checks pass. Complete screenshots were inspected
at `/private/tmp/yore-page-persistence-{before,after}.png`: both toolbars, body,
status/path and window chrome remain present. The reference has another draft
window behind it and consequently a different cascade position. No native Page
acceptance is implied. Remaining lifetime work includes sharing, delayed
callbacks, failed-open window retirement and source-preserving undo.

The separate `rich-text-font-query.mjs` probe records an important compatibility
constraint: browser toolbar emphasis follows the beginning of a mixed selection,
while a collapsed inline boundary can use the preceding text. Font runs alone
are insufficient to resolve caret typing state; structural affinity and pending
typing formats must be carried by the shared command owner.

Persistence increment gates pass: 6,962 tests, 45 conditional skips, 0 failures;
151,648 assertions across 821 files, plus lint, format and configured typecheck.
The awaited-quit browser check confirms the final queued Unicode body is saved
and the application registry has zero Page windows. Its first probe ran before
boot readiness; the corrected probe waits for the desktop. Post-quit verification
uses the application registry because querying the disposed widget correctly
throws. These are programmatic browser journeys, not physical input evidence.

## Page source acquisition and delayed callbacks

A first Page open now reads and validates its source before mounting a window.
An existing editor is reused without rereading over its unsaved buffer. Stat
errors other than ENOENT and parent-folder failures propagate, and a missing
read-only document rejects explicitly. If editor initialization fails after
mounting, the provisional window is destroyed while the original failure is
re-thrown. The driver cancels save/awareness timers on close and editor disposal;
the focus timer belongs to the editor. Async picker, clipboard, find and embed
continuations check their original editor's active lifetime before touching UI.

The browser probe `docs/repros/page-failed-open.mjs` confirms a null-body record
rejects with ENOENT, publishes no window, leaves the stored body unchanged and
opens after repair. The ordinary unchanged/save/edit/close/reopen journey still
passes all six checks. These probes use dedicated browser test documents.
Sharing retirement, pending-work cancellation during application startup and
shared rich-command authority remain unfinished.

Final source-acquisition checks pass after a fresh reload. The separate
`page-owner-retirement.mjs` journey saves a queued edit during quit, verifies
zero registered Page windows and a cleared save timer, and calls the retired
driver's focus/schedule/flush methods without touching disposed widgets.
All four gates pass: 6,962 tests, 45 conditional skips, 0 failures; 151,648
assertions across 821 files. Picker cancellation and sharing are not proven
complete by this narrower owner test.

## Replacement and semantic formatting commands

`replaceRichDocument` connects text replacement, plain paste and admitted HTML
insertion to the revision-checked document/history owner. `markRichDocument`
connects explicit semantic marks to the same owner while retaining directional
selection. No-op marks add no history step, and undo restores the original
source snapshot. CSS-aware toggling and collapsed-caret typing marks still need
the complete command resolver.

Investigation corrected an earlier architectural assumption: live browser Range
edits do not reparse HTML. Inserting text at a table boundary can leave it inside
a TR; reparsing moves it before the table and changes text offsets. The codec
now shares the same scrub/project functions between parsed input and structural
admission. Transactions use structural admission, preserving the live tree and
caret; explicit serialization round trips still perform parser repair. HTML
paste is sanitized before insertion, then the resulting tree is admitted.
Import/reopen still uses HTML parsing, as the existing browser does.

The expanded `rich-text-range.mjs` probe compares complete document transactions
against browser Range edits: live markup, offset text and insertion caret all
match across 1,224 cases, including table boundaries, embeds and Unicode. This
is detached programmatic browser evidence, not native or physical input
acceptance. Page has not switched editing authority to these commands yet.

Future hosts must realize the admitted structural tree directly, not re-import
its HTML on each render; doing so would recreate the same table/caret bug. The
serialized HTML remains the persistence/export projection. Final command gates
pass: lint, format, configured typecheck, and 6,965 tests with 45 conditional
skips, 0 failures and 151,665 assertions across 821 files. The final reloaded
browser module passes all 1,224 comparisons.

## Rich editing lifetime owner

`RichEditingSession` holds the authoritative rich document and derives offset
text for the existing editing protocol. It creates the same mounted lifetime
and session identity used by Text, publishes through `acceptEditingObservation`,
and retires through `endEditingProtocol`. Commands require both exact session
identity and base revision, so delayed work cannot mutate a replacement editor
or a newer selection. Read-only permits reading/selection but rejects mutation
and history commands. Policy/transaction/projection failures leave both owner
state and protocol state unchanged; policy errors retain their original object.

This is the document owner, not a replacement input adapter. The retained
RichTextEditor remains on its existing browser implementation until keyboard
structural commands, provisional composition, worker ownership and host projection
are connected. There is no second flat-text editing buffer, renderer shell or
claimed native admission. Four focused owner tests cover history/projection,
stale lifetimes/revisions, read-only behavior and failure atomicity.

The Range diagnostic now also dispatches every case through the rich session
owner: all 1,224 cases match browser markup, offset text and caret positions.
A duplicate diagnostic-local variable was caught by executing the browser
module and corrected before collecting the result. Four gates pass: 6,969 tests,
45 conditional skips, 0 failures and 151,696 assertions across 822 files. The
owner remains unconnected to production host input pending the work above.

## Provisional rich composition

The rich owner accepts provisional text/selection updates, commit and cancel.
Each candidate is built from the original committed document and selection;
`document` remains the persistence/history authority while `presentation` and
the editing protocol project the candidate. Candidate revisions advance
independently of committed document revisions, preventing delayed input from
matching an older candidate. Commit records one Composition history entry;
cancel restores the exact source/selection and leaves history unchanged.
Retirement drops provisional input and restores its retained committed protocol
projection without parsing or invoking policy callbacks.

`replaceRichRange` now also reports the inserted nodes' span. Composition uses
that span instead of the Range collapse boundary: a table row's closing boundary
can include a synthetic block newline after the actual inserted text. Candidate
selection is validated in UTF-16 units. Other editing commands explicitly require
composition to finish first; host adapters must coordinate that transition.
Read-only rejects candidates/commits but permits cancellation of an existing
candidate. Four new model tests cover repeated Japanese candidates and single
undo, cancellation/directional selection, table offsets, malformed updates,
stale commits and retirement. These are synthetic model tests, not browser or
macOS IME/candidate-window acceptance. Host input and worker integration remain
unfinished.

Composition increment validation: the eight session tests pass with 69 assertions;
the full suite passes with 6,973 tests, 45 conditional skips, 0 failures and
151,734 assertions across 822 files. Lint, format and configured typecheck pass.
The fresh-browser Range/transaction/owner matrix still passes all 1,224 cases.
This confirms replacement compatibility, not physical composition acceptance.

## Worker-owned rich document

`RichEditingWorker` uses the existing module-worker factory and keeps parsing,
transactions, history and composition inside one `RichEditingSession` in the
worker. Replies expose the committed snapshot, provisional presentation and
bounded history labels, not the full undo snapshot stack. The client keeps its
mounted identity local; the worker's session identity never depends on object
identity surviving structured clone. Base revisions still validate inside the
authoritative owner. A crashed worker rejects pending work and never silently
respawns an empty document. Disposal rejects pending requests, wakes policy
waiters and returns the exact awaited termination result; repeated disposal
returns the same promise. Invalid success payloads reject and retire the owner.

The existing custom-link callback remains on its original thread. The worker
posts each policy request and waits on a four-byte SharedArrayBuffer while the
client calls the synchronous policy and replies via Atomics. This preserves
callback ordering and keeps callback exceptions on the client, so its original
error object rejects the operation. The worker does not publish a failed
transaction. Shared memory is an explicit requirement; there is no synchronous
main-thread parsing fallback. Browser verification uses the existing isolated,
service-worker-controlled desktop; Bun verification uses actual module workers.

Five tests cover real composition/history and policy bridging, fake delayed
termination and exact termination failure, no restart after crash, and malformed
reply rejection. A pending worker rejection passed directly to Bun's rejection
matcher timed out; awaiting the rejection before asserting its message completes
without a timeout change. The abandoned diagnostic runner was interrupted by
its verified PID; corrected tests await normal worker retirement. The browser
probe `docs/repros/rich-text-worker.mjs` verifies six corresponding semantic
checks, including exact client callback failure identity. This is real worker
evidence, not native host-input or physical IME acceptance. Retained command
routing and host realization remain the next integration work.

Final worker validation passes all six browser checks after reload and all four
gates: 6,978 tests, 45 conditional skips, 0 failures, 151,756 assertions across
823 files. The five focused worker tests contain 22 assertions. No UI-thread
parsing fallback, process exit shortcut or native capability advertisement was
added; this worker still needs the retained editor command/host integration.

## Browser structural projection

The renderer contract now carries the admitted tree shape; the codec retains its
existing RichHtmlNode type alias. `dom/rich-text-projection.ts` creates actual DOM
nodes directly, preserving HTML/SVG namespaces, namespaced attributes, comments
and inert template contents. It does not parse markup. Construction happens in a
detached fragment and yields between node/time batches. Installation checks the
original abort signal, is allowed once, and maps the shared root to the mounted
host. A canceled build or canceled installation leaves existing host content
untouched and throws the original cancellation reason. This is cooperative
batching, not a proven upper bound on individual DOM operation/layout cost.

`docs/repros/rich-text-projection.mjs` passes nine actual browser checks covering
worker-produced table edits/carets, offsets, namespaces, templates, root mapping,
single installation and cancellation. A diagnostic installed a worker-produced
fixture in a real Page window with headings, bold/italic/underline/color, Unicode,
quote, list, table and SVG artwork. Complete 1280×900 captures were inspected
against Text 71e18e945 at identical 900×700 window geometry: both toolbars, all
fixture content, status counts/path and chrome match. Caret and taskbar state
differ; the first reference capture caught an opening animation and was replaced
by a settled capture. Local files are
`/private/tmp/yore-rich-projection-before.png` and
`/private/tmp/yore-rich-projection-after.png`; attach through gh when the PR is
ready. This was a renderer diagnostic, not a production authority switch or
native Page acceptance.

All four gates pass: 6,978 tests, 45 conditional skips, 0 failures; 151,756
assertions across 823 files. Browser-only projection checks are recorded above
rather than represented as headless DOM unit tests. Retained command routing,
selection realization, host input and native layout remain unfinished.

## Worker-to-browser selection projection

Worker snapshots now include structural anchor/focus paths computed against the
same admitted tree and embed-aware offset map as their presentation. Offset
traversal stays in the worker. The browser projection resolves only those paths
and applies both endpoints with setBaseAndExtent, retaining direction. Both
boundaries are validated before changing selection. Abort after installation
rejects with the original reason, and disconnected nodes cannot receive a
selection. The client validates returned boundary paths before accepting worker
results. Collapsed boundaries retain explicit association; the legacy default
selects the preceding inline leaf. Visual bidi caret affinity still requires
host-level acceptance beyond structural endpoint tests.

Three model tests cover 399 assertions, including Unicode/block/embed offset
round trips, empty roots, boundary association and malformed paths. Real-worker
tests remain green. `docs/repros/rich-text-selection.mjs` exercises worker
requests through actual mounted shadow-root projections. The first comparison
incorrectly required every DOM selection to round-trip its logical offset:
Chromium normalizes offsets inside grapheme clusters and at synthetic block
newlines. An independently DOMParser-created browser reference confirms all
139 such normalizations in the matrix; all 214 compatibility checks pass while
the worker retains the original logical selection. Host input routing must
correlate projection echoes instead of adopting normalized echoes as new user
input. That routing remains implementation work.

All four gates pass: 6,981 tests, 45 conditional skips, 0 failures; 152,155
assertions across 824 files. The browser matrix is programmatic selection
evidence, not physical keyboard/IME acceptance or native Page realization.

## Ordered immediate worker input

The worker now accepts a restricted immediate-input command set separately from
revision-bound requests. Typing resolves the directional selection inside the
worker when its message is processed. Rapid characters, undo/redo and composition
updates therefore follow message order without calculating ranges from an older
host snapshot. Explicit selections, range replacements and marks still require
the originating revision; delayed clipboard or geometry results must use that
path. Runtime validation rejects positional commands on the immediate path.
Read-only, composition admission and mounted-owner retirement checks still apply.

Two real Bun worker tests enqueue entire sequences before receiving any replies:
reversed-selection replacement with Hebrew, emoji and combining text; stale paste
rejection; undo/redo; provisional candidates, commit, following typing and rejected
read-only input. The session test also rejects an unversioned selection and input
after disposal. The Chromium worker probe adds eight passing ordering checks;
the six previous worker checks also pass. Evidence is at
`/private/tmp/yore-rich-input-order-browser.json`. These are programmatic worker
checks, not physical HID/IME acceptance. Production Page input routing, projection
echo correlation, render completion and native rich realization remain unfinished.

All four gates pass for this increment: 6,984 tests, 45 conditional skips,
0 failures; 152,171 assertions across 824 files. No gate or budget changed.

## Selection feedback to the rich owner

The DOM projection records actual anchor/focus endpoints after applying a worker
selection, including Chromium normalization. Repeated selectionchange observations
at those endpoints report an echo. A user pointer/navigation intention releases
that expectation; subsequent observations return structural boundary paths. Hosts
must pair those paths with the revision of the installed projection. The new
revision-bound `select-tree` command resolves offsets inside the worker, retaining
direction and rejecting stale paths before traversal. This command is permitted
for read-only documents just like ordinary selection; it cannot bypass active
composition admission or mounted-owner retirement.

Host lookup follows only endpoint ancestry and checks boundary ownership, without
rescanning document text on the main thread. Selections outside the editor are
ignored; unowned nodes, changed endpoint text or structural boundaries and retired
projections reject explicitly. Atomic embed payload is not editable content.
Production event routing must still release echoes on actual user intentions and
carry the installed revision. These primitives do not yet switch Page's authority.

Validation: 230 real Chromium matrix checks pass, including 139 normalized
selections, feedback through the worker, outside/foreign-node handling and exact
cancellation. A diagnostic attempting to force a container boundary was removed:
Chromium normalized it to a leaf while editable and cleared shadow selection when
editing was disabled. That test did not exercise the intended structural guard.
The focused model/session suite passes 673 assertions. All four gates pass:
6,986 tests, 45 conditional skips, zero failures, 152,373 assertions across 824
files. Browser evidence is `/private/tmp/yore-rich-selection-feedback-browser.json`;
it remains programmatic evidence, not physical HID/IME or native Page acceptance.

## Awaited rich document/presentation coordination

`RichEditingController` coordinates the existing worker and a host preparation
callback. It does not edit a second document. A callback receives a closed tree,
selection and revision plus a cancellation signal, builds off-surface, and returns
a synchronous installation step. Each operation resolves after installation;
`flush()` captures the tail accepted when called, so later input belongs to a new
checkpoint. Selection/range requests retain their original revision while typing
remains relative to the preceding worker state. Every command has its own returned
failure; a subsequent explicit command can proceed after a rejected transaction.

Host failure is different: the worker may already have committed. The controller
retains that confirmed snapshot, latches the original host error and stops further
admission instead of pretending to roll back or save successfully. A successfully
installed projection retires its predecessor's signal. Disposal stops admission,
cancels preparation/installed projections, and awaits both outstanding work and
worker termination. Retirement failure remains the exact original value and is
reported only after host work settles. Synchronous close during installation is
checked again before publishing the presented snapshot.

Six real-worker tests cover checkpoint ordering, delayed projection, command and
projection failures, superseded signals, cancellation, delayed/failed retirement,
and reentrant close. The real Chromium worker/DOM probe
`docs/repros/rich-text-controller.mjs` passes eight checks: rendered Unicode input,
echo correlation, predecessor retirement, confirmed bytes before a blocked
presentation, idempotent close, cancellation identity, no late installation, and
retirement of every projection. Evidence is
`/private/tmp/yore-rich-controller-browser.json`.

This coordinator still needs attachment to the retained RichTextEditor command
and event path. Page's current synchronous reads/writes, history/collaboration
callbacks, and save/close lifecycle must migrate together. Native realization and
physical HID/IME acceptance remain unfinished; this diagnostic is not an app
migration or native acceptance claim.

All four gates pass: 6,992 tests, 45 conditional skips, zero failures;
152,405 assertions across 825 files. No budget or gate was relaxed.

## Page persistence awaits editor checkpoints

The retained RichTextEditor now exposes `checkpointHtml()`: a request captures
accepted editing work and returns an awaited HTML snapshot. The existing browser
surface commits synchronously, so its adapter captures HTML immediately and
returns that completed snapshot. This is an explicit capability operation, not a
fallback for an unsupported asynchronous owner. The worker controller's flush will
supply the boundary when command routing migrates; the worker does not yet own
Page's editing surface.

Page now passes checkpoint promises directly to its ordered persistence owner.
The queue awaits each checkpoint in request order, then performs its write. A
later checkpoint resolving first cannot overtake an earlier save. Rejected
checkpoints are observed immediately while waiting behind other operations, and
the exact failure reaches the corresponding save/close caller. They neither write
nor advance the saved-content comparison. A later explicit save can retry.

Unit tests cover reverse checkpoint completion, checkpoint failure/no write/retry,
and the retained task contract. The real Page/VFS probe
`docs/repros/page-checkpoint.mjs` injects delayed and failed checkpoint promises
and passes eight checks: held bytes, ordered final content, exact failure,
unchanged storage after failure, awaited close, successful close, persisted retry
and reopened retry. These injected delays verify the application's await contract,
not actual worker routing or physical input. The ordinary Page persistence probe
also passes all six checks, including unchanged original source and inode identity.

Complete screenshots were inspected against the earlier known-good Text capture:
`/private/tmp/yore-page-persistence-before.png` and
`/private/tmp/yore-page-checkpoint-after.png`. Both toolbar rows, Unicode text,
status counts and document path match; the reference has an extra draft behind
it, a different window cascade position, taskbar entries and clock. No visual
layout changes were intended. Probe results are
`/private/tmp/yore-page-checkpoint-browser.json` and
`/private/tmp/yore-page-checkpoint-delayed-browser.json`.

All four gates pass: 6,995 tests, 45 conditional skips, zero failures;
152,417 assertions across 825 files. Native Page remains explicitly unsupported.

## Shared keyboard deletion (incomplete structural coverage)

The worker now accepts immediate Backspace/Delete intentions. Inline deletion
uses the existing structural range primitive and records one Delete history step.
A synthetic paragraph LF is detected separately: treating it as an ordinary
Range deletion can remove the entire block that supplied the LF. Adjacent leaf
paragraphs/list items with identical block tag, namespace and attributes can join
while retaining inline descendants. Mixed block styles, table boundaries,
cross-paragraph range deletion and other structural conversions explicitly reject
before publication; Enter, word deletion and richer list rules remain work.
These limitations prevent enabling this as Page's full keyboard authority yet.

Edited empty paragraphs receive a caret BR without modifying unrelated empty
paragraphs. Surviving copies are identified directly by the range operation,
rather than guessing paths after deletion. Inline mark ancestry is retained:
an emptied bold paragraph is `<p><b><br></b></p>`, whereas Chromium emits
`<p><br></p>` and keeps bold as an internal typing style. The probe verifies the
same text, caret and bold state, and reports the markup difference explicitly.
It does not claim byte-identical edited serialization or all formatting parity.

Unicode investigation found two distinct behaviors. Bun's segment containing(1)
on `a👩🏽‍💻b` included the preceding `a`, whereas its segment iterator produced
correct boundaries; deletion uses the iterator. Chromium Backspace removes one
scalar from non-emoji composed text (including accents/vowel signs/conjuncts),
while Forward Delete removes a grapheme. Emoji sequences and CRLF stay intact.
Tests cover forward/backward emoji, combining accents, an interior regional-flag
boundary, directional selection undo, compatible joins, empty blocks and atomic
rejection of unsupported structural conversions. `docs/repros/rich-text-deletion.mjs`
compares nine real-worker/browser cases: text, caret and bold-state checks pass,
with the single empty-bold markup difference recorded in
`/private/tmp/yore-rich-deletion-browser.json`. This is programmatic reference
engine evidence, not physical keyboard acceptance or native Page admission.

All four gates pass: 6,999 tests, 45 conditional skips, zero failures;
152,446 assertions across 826 files. No gate or budget changed.

## Deleting selections across compatible paragraphs

Keyboard deletion now handles ranges across compatible sibling leaf blocks,
including paragraphs inside a quote and sibling list items. It removes selected
intermediate blocks and joins the surviving endpoint fragments without flattening
inline marks. Deleting all content retains a caret line. One Delete transaction
contains the result; undo restores the original source and directional selection,
and redo restores the same edited snapshot. The preceding section's blanket
cross-paragraph rejection is superseded for these compatible sibling cases.
Different surviving block tags/attributes, nested structural transitions and table
cells still require explicit conversion rules and reject atomically.

The range primitive now accepts a start affinity while preserving its existing
default. Keyboard deletion beginning on a synthetic block LF uses end affinity,
keeping the start inside the preceding paragraph instead of selecting that whole
paragraph for removal. Surviving block copies are identified directly before the
join and placeholder insertion; unrelated empty blocks remain untouched.

Six deletion tests pass 77 assertions. The expanded real-worker/Chromium deletion
probe passes 17 text/caret/bold-state comparisons, including the eight new
cross-paragraph cases. The previously documented empty-bold serialization
difference remains the only reported HTML difference. Evidence is
`/private/tmp/yore-rich-range-deletion-browser.json`. This remains programmatic
worker evidence; full Page input routing, Enter/word commands, mixed-style joins,
table editing and native rich realization are unfinished.

All four gates pass: 7,001 tests, 45 conditional skips, zero failures;
152,494 assertions across 826 files. No gate or budget changed.

## Shared Enter and Shift+Enter

The worker now has immediate paragraph/line-break commands. Paragraph splitting
copies the inline ancestry at the caret, preserves the surviving siblings, and
positions the caret in the new block. Nonempty list items split into sibling
items. Enter at the end of a heading starts a default DIV; unwrapped text follows
the browser's default DIV separator behavior. Shift+Enter inserts BR nodes inside
the actual caret container, including a trailing caret placeholder when needed.
Replacing a selected range uses shared structural deletion and then the split in
one published transaction, so undo restores source and direction in one step.
Empty list-item exit and table paragraph splitting still explicitly reject.

The range primitive accepts an optional validated collapsed structural boundary.
This matters for empty containers: flat offset zero alone also describes the
fragment before the paragraph. Its original default range semantics are unchanged.
Splits retain each existing ID once instead of duplicating the paragraph ID as
Chromium's execCommand does in the measured fixtures. An Enter/Shift+Enter on an
empty `<p></p>` establishes caret lines in the shared model; Chromium's command
API returns false and leaves that empty paragraph untouched. This is an explicit
behavior difference, not a passing parity claim. Both shared outcomes have exact
HTML, offset-text and caret assertions in the browser probe and model tests.

`docs/repros/rich-text-break.mjs` exercises 30 real-worker/browser cases. Twenty-eight
compare text, caret and bold state with the browser engine; two record the empty-P
behavior difference and assert the shared structure independently. HTML differences
for ID retention and empty paragraphs are reported separately. Evidence is
`/private/tmp/yore-rich-break-browser.json`. These are programmatic commands,
not physical keyboard or IME acceptance. Page still needs production command/input
routing and native rich realization before this becomes its editing authority.

The focused break/range suite passes 102 assertions. All four gates pass:
7,007 tests, 45 conditional skips, zero failures; 152,568 assertions across 827
files. No gate or budget changed.

## Empty list-item Enter and structural caret affinity

Enter now exits an empty item from UL/OL into a default DIV, splitting the list
around it and retaining both surrounding fragments. Nested empty items outdent
one list level when their containing list ends the parent item. When content
follows that nested list, the exit stays inside the parent item, preserving the
following content. Empty parent items disappear on outdent. Attributes and
explicit list numbering survive; split lists keep their ID on only one fragment,
and the lifted empty item retains its own ID and inline formatting. The preceding
empty-list-exit rejection is superseded for the covered structures.

A nested empty item exposed an ambiguity in the existing offset projection:
parent text ending just before the child BR can have the same offset as the
child's caret. Host structural selection now retains following-side affinity,
including when the host reports an enclosing inline/container boundary. Rich
caret resolution honors that side for atomic BR/embed leaves. The default and
the shared legacy offset map remain unchanged. Without this, Enter at the empty
child could split the parent item instead of outdenting the child.

The focused break/selection suite passes 697 assertions. The real-worker/browser
probe `docs/repros/rich-text-list-exit.mjs` passes 11 text/caret/bold comparisons:
single and middle items, explicit ordered-list numbering, quoted lists, nested
fragments, empty parent, following parent content, inline marks and IDs. The one
reported HTML difference is intentional retention of the lifted item's ID, which
Chromium drops. The existing selection matrix also passes all 230 checks, with
139 browser normalizations unchanged. Evidence is
`/private/tmp/yore-rich-list-exit-final-browser.json`. The existing 30-case break
probe also passed with its previously documented empty-P and ID differences.

These are programmatic command/selection checks. They do not establish physical
keyboard acceptance, all list formatting/indent/outdent commands, table paragraph
splitting, production Page worker ownership, or native rich-text realization.

All four gates pass: 7,009 tests, 45 conditional skips, zero failures;
152,599 assertions across 827 files. No gate or budget changed.

## Cell-local editing and exact structural selections

Enter in unwrapped TD/TH content now inserts cell-local line breaks, matching the
browser; an existing paragraph inside a cell still splits into paragraphs inside
that same cell. Neighboring cells and cell attributes remain unchanged. Table row
and cell creation/removal, multi-cell selections, and cross-cell editing are not
thereby implemented. Earlier blanket rejection of cell Enter is superseded by
these local operations.

Empty cells cannot be identified by flat offsets plus boundary affinity alone:
an empty cell may share its offset with the next cell's text. Rich document
snapshots now retain a validated immutable structural selection when supplied by
the host. Its paths must map to the declared offsets. Worker presentations use
those exact paths, history preserves them, and moving between empty containers
with identical offsets still produces a selection observation. Ordinary offset
selection clears the structural hint; editing commands either produce a new
validated boundary or discard the old one.

Typing uses the inserted text node's end rather than the legacy generic Range
collapse position, which can lie beyond a cell's synthetic closing LF. Generic
programmatic range replacement keeps its prior caret contract. Composition keeps
both empty and nonempty candidate boundaries inside the selected cell and cancel
restores the exact committed target. A semantic no-op retains original source
bytes and history but adopts the admitted tree when needed, so an empty candidate
text node's structural path remains valid even though serialized HTML is unchanged.
Deletion at a cell's edges cannot consume neighboring cells; deleting its last
text supplies a caret line.

Five focused cell tests pass 28 assertions. The real-worker browser probe
`docs/repros/rich-text-cell.mjs` passes 29 checks: 22 exact Enter comparisons across
TD/TH, plain/marked/paragraph/empty content, plus seven empty-cell selection,
typing, deletion, composition and undo checks. The wider browser regressions pass
1,224 range cases, 230 selection checks (139 normalizations), worker policy/history,
queued input and awaited-controller retirement. Evidence is
`/private/tmp/yore-rich-cell-browser.json` and
`/private/tmp/yore-rich-cell-regressions.json`. These remain programmatic worker
checks, not physical IME acceptance or a production Page/native ownership switch.


The first full gate run caught an obsolete expectation that cell-boundary
Backspace throws. That assertion was replaced by an explicit unchanged-document
and unchanged-history test for the now-supported boundary no-op; unsupported
cross-cell range conversion remains tested separately.

All four gates pass: 7,013 tests, 45 conditional skips, zero failures;
152,623 assertions across 828 files. No gate or budget changed.

### Exact insertion font context

`richFontAtPoint` resolves inherited weight/style along a validated structural
caret path, including empty inline wrappers and empty table cells. Flat font
runs cannot represent those positions. Container boundaries use their own
ancestry; choosing a neighboring leaf remains the selection-affinity resolver's
responsibility. Unknown CSS values remain unknown, and comment or atomic embed
interiors are rejected. Eleven font-state tests pass (42 assertions). This is
an insertion-context primitive, not yet production toolbar query state or
collapsed typing-mark overrides.

### Caret font overrides and composition

The session now accepts revision-bound `typing-font` commands for explicit bold
and italic values at a collapsed caret. Pending overrides are included in worker
snapshots. They advance the editing protocol but leave document source, tree and
history untouched. Typing and IME candidates use the same structural insertion
path with platform-owned font attribute serialization; an explicit normal value
can override inherited bold/italic. A typed insertion or committed composition
is one history entry. Cancel retains pending font values and restores the exact
committed document. An empty candidate adds no formatting-only saved span.
Selection commands, programmatic replacement/mark commands, undo and redo clear
the pending overrides; Enter and ordinary typing retain them.

Four new session tests cover byte preservation, inherited-format overrides,
composition, cancellation, empty commits, read-only rejection and undo/redo.
`probeRichTypingFont` in `docs/repros/rich-text-worker.mjs` passed six real browser
worker checks, including computed font weight/style after rendering the result.
This is programmatic evidence, not OS IME acceptance. Toolbar toggle resolution,
other inline marks, production host wiring and native rich rendering remain.

Caret `typing-font` commands may now omit `enabled` to toggle. The worker first
uses pending overrides, otherwise resolves the exact caret ancestry (including
empty wrappers). Platform-owned command-state interpretation uses the measured
browser bold threshold of 600 and recognizes oblique as italic. Unknown CSS
context rejects an implicit toggle without publishing state; explicit values
still work. Two additional session tests cover thresholds, repeated toggles,
empty structural boundaries and failure atomicity. The six browser worker font
checks also pass with implicit toggles. This remains collapsed-caret behavior;
range formatting and production toolbar wiring are separate outstanding work.

### Effective font range commands

Explicit range Bold/Italic commands now enforce effective font state after
semantic wrapper editing. A selected leaf that still disagrees with the command
gets a platform-serialized override; unrelated styles, links, IDs, text offsets
and unselected content remain in place. This handles inherited CSS bold, normal
resets nested inside B, unresolved inherited values, and italic declarations
retained on attributed wrappers. The combined operation is one document history
entry, with exact original source restored on undo. Other marks retain semantic
handling; this does not claim CSS decoration removal or range toggle resolution.

`probeRichRangeFont` passed four browser worker cases (12 checks for computed
format, one undo and exact source restoration). Two additional unit tests cover
link/ID preservation, surrounding styles and these inherited CSS cases.

### Unified font intentions

`format-font` now dispatches Bold/Italic against the owner's current selection:
collapsed carets update pending typing style, ranges use one effective-font
transaction. It is available both as a revision-bound command and as ordered
immediate input for keyboard shortcuts. Mixed ranges derive toggle state from
the first selected text run, independent of selection direction, matching the
measured legacy browser behavior. Explicit values bypass toggle inference.

Two session tests cover caret-to-range flow, directional selection preservation,
mixed range toggle decisions and history. `probeRichFontToggle` compares computed
per-character weight with Chromium execCommand in four forward/backward mixed
range cases; all four matched and each shared edit had one undo entry. This
provides a host-neutral command for future toolbar wiring; the production
RichTextSurface still owns browser editing until the remaining integration lands.

### Production export checkpoints

Reviewing the production adapter identified synchronous HTML/Markdown export
reads in addition to the previously repaired save boundary. Page's exporter now
awaits `checkpointStandaloneHtml` or `checkpointNodes`. The retained contract
returns promised snapshots; the current synchronous DOM surface captures before
yielding, including standalone theme-color resolution and plain-data node copies.
This preserves existing output while allowing the future shared owner to await
accepted editing work. It does not switch production document ownership.

The toolkit test verifies result routing, awaiting and original failure identity.
`probePageExportCheckpoint` opens an actual Page/VFS document, captures HTML and
node checkpoints, changes the surface, and verifies both exports retain earlier
content while the later edit survives (three passing browser checks).

### Worker-confirmed font state

Worker snapshots now include nullable Bold/Italic state derived from the exact
presentation selection and pending caret overrides. Formatting commands and
snapshot queries share `richFontFormatState`, removing duplicate toggle logic.
Mixed ranges use selection-start text; empty carets retain structural context.
Unresolved CSS and noneditable comment/embed interiors yield unknown state rather
than claiming normal formatting or making an otherwise valid document unreadable.
The client validates the new state before publishing a worker reply.

Two real-worker tests cover pending styles, composition cancellation, range
formatting, undo and unresolved CSS. The browser typing-font probe now also
compares the confirmed font state with rendered output (seven passing checks).
The production toolbar has not yet switched from its legacy query path.

### Idempotent font commands

Explicit Bold/Italic commands now check effective state before semantic editing.
If all selected text already matches, original source, tree, history and redo are
retained. Mixed-range Bold also avoids wrapping already-bold CSS text in B, which
would otherwise increase weight 700 to 900. Structural selection is preserved on
these no-op commands. Two regression tests cover source/redo retention and mixed
weights; `probeRichFontIdempotence` passed four browser checks for no-op behavior,
actual rendered weights and source/redo after undo.

### Shared Skia numeric font weights

Native rendering investigation found that styled paragraph ranges clamped an
inherited numeric font weight >=600 to 700 on the variation axis. The base
paragraph already retained the numeric value. Range styles now do the same, so
adding underline or another range style does not silently change font weight.
The CanvasKit regression observed the actual builder request (600 incorrectly
became 700 before the fix), then checks weights 600/800/950 and unchanged caret
geometry. The paragraph suite passes 18 tests/21,276 assertions. The existing
native FFI paragraph wrapping/hit-test regression also passes 23 assertions;
that native regression does not itself prove variable-weight visual parity or
native Page acceptance. Rich-text admission remains explicitly unsupported.

### Numeric styled range contract

Public styled-text formats and renderer ranges now accept numeric weights in
addition to normal/bold. DOM range and link-hover styles retain the value;
rich-document HTML output/import round-trips numeric weights and explicit normal
resets instead of quantizing everything >=600 to bold. Skia's range regression
also checks explicit numeric overrides against the base paragraph geometry and
actual variation requests (18 tests/21,282 assertions). The browser renderer
probe verifies rendered 450/650/950 weights, HTML round-trip, and normal inside B.
This extends the existing styled-text path required by native rich layout; it
is not an alternative rich document owner or a completed native Page renderer.

### Explicit font slants across hosts

Styled ranges and typography now carry explicit normal/italic/oblique slants,
with precedence over the legacy italic boolean. DOM styles (including code
ranges and link hover), rich-document HTML, toolkit codecs and Skia preserve
that distinction. The native FFI exposes Skia's existing Oblique enum value 2;
no native library rebuild or vendor change is needed. Raised/lowered Skia runs
retain the chosen slant. Oblique angles remain outside this closed range type.

Codec testing also exposed numeric weights being dropped when renderer ranges
were raised back to toolkit Run values. An internal formatter hook, parallel to
the existing Run resolver, now retains values without a fluent shorthand.

Focused codec/CanvasKit tests pass (44 tests/21,335 assertions). Three browser
checks verify rendered slants and both toolkit/HTML round-trips. Native FFI
paragraph tests pass 31 assertions, covering slant admission, nonzero caret
geometry and exact resource retirement; this is not visual native Page or
physical keyboard/IME acceptance.

Validation for this change: all four gates pass; full-suite rerun reported
7,035 pass/45 conditional skips/0 failures. The first run, concurrent with
typechecking, hit the unchanged Wren worker boot budget (119 ms vs 100 ms).
The subsequent run after typechecking finished passed without a budget change.

### Nested run inheritance correction

The new codec formatter initially copied absent weight/slant properties as
undefined. A regression test demonstrated that an imported underlined child
then erased a parent's Bold/Italic. The codec now copies only supplied values.
Run merging also lets an explicit child legacy italic flag override a parent's
explicit slant, while a child's explicit fontStyle retains precedence over the
parent's italic flag. All 27 styled-text tests pass (51 assertions). The browser
slant probe now checks inherited bold/italic/underline as well; four checks pass.

### Structural clipboard fragments

`cloneRichSelection` clones an exact structural selection from the admitted tree,
with Range.cloneContents semantics. It retains partial ancestors, comments,
empty containers and selected cell structure without reparsing the fragment as
an HTML document. Reverse selections use the same fragment; stale paths fail.
The source tree is not mutated. The browser probe in
`docs/repros/rich-text-clipboard.mjs` compares 179 offset selections across six
markup/Unicode fixtures; all match Chromium's fragment serialization.

This is a structural extraction primitive, not finished clipboard integration.
Context outside the common ancestor is intentionally absent, as with native DOM
Range cloning. Clipboard styling must still materialize inherited formatting,
and plain-text export, worker query, OS publication and cut retirement remain
separate work. No OS clipboard was read or overwritten by these checks.

### Inline clipboard context

`cloneRichInlineContext` now wraps the structural fragment with its excluded
inline ancestors up to the nearest block. Partial links retain their target;
B/I/SPAN and other inline wrappers retain their attributes without duplicating
wrappers already in the clone. Paragraph/table/cell containers are not pulled
into a local text copy. Selections inside configured atomic content are rejected.
Collapsed selections produce no formatting-only fragment.

Two additional tests cover forward/backward nested context, cell-local copying
and source preservation. Four browser checks verify selected text, link target,
painted bold/italic and absence of table wrappers; all 179 original structural
clone comparisons still pass. Inherited block styling, plain-text clipboard
serialization, worker query/publication and cut integration remain unfinished.

### Revision-bound worker fragment query

The shared session/worker now accepts `read-selection-fragment` as a version-bound
read, including for read-only documents. Its result contains the inline-context
fragment, the selected text in editing-offset space, and the originating
revision. It does not advance sequence, change history, retain clipboard data in
later snapshots, or expose provisional composition as committed selection data.
The client validates fragment shape/revision before publication. Unversioned input
cannot request it; stale revisions and unfinished composition are rejected.

Two tests cover source/history/sequence preservation, read-only access, queued
later typing, composition exclusion and stale rejection. Six browser worker
checks pass. The full rich suite passes 113 tests/1,280 assertions. A diagnostic
run reproduced a Bun assertion stall at `expect(promise).rejects` after typing
had already completed; awaiting/catching the rejection before asserting, as in
neighboring worker tests, passes in 30 ms with the same 5-second budget. Gated
`YORE_RICH_TEST_TRACE` phase logging remains available. This is a capture query,
not OS clipboard publication or completed cut/paste integration.

### Capture without host reconstruction

The controller exposes `selectionFragment(baseRevision)` through its ordered
worker queue. A reply at the already installed revision updates confirmed
transport data without rebuilding the host tree or retiring its geometry/selection
lifetime. This matters for copy: a read must not reset the selection it is reading.
Actual edits still prepare/commit a new projection and retire the prior one;
worker or projection failures keep their existing failure semantics.

The controller regression passes with capture, ordinary read, next edit, stale
rejection and disposal checks. A real worker/DOM projection probe passes five
checks: stable nodes, stable selection, live installed signal, captured text,
and correct next-edit replacement. The rich suite passes 114 tests/1,293
assertions. Production host input/clipboard wiring remains outstanding.

### Shared clipboard-write lifetime

`copySelection` now coordinates the worker capture and an injected host writer
inside the existing controller. Captures retain their originating revisions;
writes publish in request order while editing input remains independent. A failed
intervening capture cannot let a later write bypass an earlier pending write.
Host failures retain their original identity and do not poison subsequent edits.
Disposal aborts the shared writer signal, rejects new copies, and awaits all
accepted host transfers as well as worker retirement; it does not fake successful
publication after cancellation.

Three controller tests cover continued typing, failure identity, ordered writes,
stale capture, disposal identity and exact waiting. Six real-browser checks use
an injected writer to verify capture and retirement (no OS clipboard access).
The rich suite passes 117 tests/1,307 assertions. Actual clipboard encoding,
platform writer wiring and cut/paste integration remain outstanding.

### Cut after successful publication

`cutSelection` uses the controller's ordered transfer lifetime. It checks current
host editability, captures the requested revision, awaits publication, checks
editability again and submits a revision-bound `cut-selection`. The worker uses
shared structural deletion with a single Cut history entry. Intervening typing
or selection movement causes stale rejection instead of deleting newer content.
Writer failure preserves the original failure and leaves the document unchanged;
a collapsed caret does not write or delete. Unsupported nonempty structural cuts
remain explicit, and an already successful clipboard write is not rolled back
if a subsequent cut is rejected.

Three controller tests cover publication-before-delete, exact source undo,
writer failure, intervening typing, read-only changes and collapsed carets. Six
browser projection checks pass using an injected writer; no OS clipboard was
accessed. The rich suite passes 120 tests/1,323 assertions. Platform clipboard
encoding/wiring and production rich editor ownership are still outstanding.

### Async paste and mutation-aware checkpoints

`pasteSelection` now owns an injected asynchronous reader, retaining the original
worker revision, directional range and exact structural caret. It rechecks host
editability and lifetime after reading, then applies through shared replacement
policy/history with one Paste entry. Raw empty clipboard data is a no-op; read
failure identity is preserved. Pending reads participate in awaited disposal.

Controller checkpoints now capture pending mutating transfers (cut/paste) as well
as the accepted input tail. They await those exact promises and select the latest
confirmed revision among them, without pulling later input into the checkpoint.
This closes the save-before-paste/cut completion gap in the previous controller.
Copy-only publication remains independent of document checkpoints.

Four tests cover deferred paste checkpoints, CRLF text conversion, source undo,
reader failure, empty data, exact empty-cell insertion, HTML sanitization, stale
input and accepted cut checkpoints. Five browser checks verify delayed paste,
rendered sanitized markup, one undo, later-input isolation and original-source
restoration. The rich suite passes 124 tests/1,336 assertions. Readers/writers in
these tests are injected; platform clipboard and production Page wiring remain
outstanding, as does full inherited-style clipboard encoding.

### Sanitized-empty paste preserves selected content

Paste now has an explicit shared command distinct from programmatic replacement.
Its admission runs once before replacement; if admission removes every node,
the existing document, structural selection, typing format and history remain
intact. Generic empty replacement still supports intentional deletion. This
prevents script-only clipboard HTML from deleting a selected passage.

The rich suite passes 125 tests/1,343 assertions; lint, formatting and typecheck
pass. Five browser worker/projection checks confirm unchanged rendered content,
source, selection and history, followed by sanitized mixed-content insertion
with one Paste undo entry. These use an injected reader, not the OS clipboard.
Production rich-editor integration remains outstanding.

### Production ownership migration audit (after 99f3cbda4)

The next integration must replace the entire editing owner. Routing only typing
into the worker while leaving toolbar actions in `execCommand` would create two
history owners and permit DOM changes the worker never observes. The concrete
production boundary is `RichTextEditor` -> retained `RichTextAction` ->
`dom-renderer.ts:richTextCommand` -> `RichTextSurface`.

| Existing contract group | Shared implementation / work still required |
| --- | --- |
| HTML/document loading and synchronous reads | Worker opens admitted HTML and retains original source; production initial load must await its presentation before `persistence.loaded`, status, toolbar state and history initialization. A lossy styled-document projection cannot replace source ownership. |
| HTML/node checkpoints | Awaited widget and Page save/export ports exist. Bind them to the controller's accepted-work checkpoint, retaining exact errors and request ordering. |
| Selection and offset reads | Structural and flat selections exist in the worker/projection. Host observations must retain the presented revision; pending input cannot silently reinterpret old geometry. |
| Text, replacement, paragraph/line break, deletion, composition | Shared commands exist with explicit structural limitations. DOM `beforeinput` and native text/IME events still need one ordered route and cancellation of browser mutation. |
| Bold/italic and format state | Shared effective-font commands and confirmed state exist. Route toolbar/key commands through these; do not query the browser undo/formatting engine afterward. |
| Other marks, font/name/size/color, block alignment and lists | Semantic range marks are partial; effective typing state and remaining commands need completion before production parity. |
| Links, inline inserts, embed replacement/removal/layout | Existing retained commands must become shared tree transactions. Runtime embed IDs stay session-local and must not alter saved markup. |
| Find highlights and reveal | Keep host-only decoration/geometry; replacement belongs to shared history. Decorations must not enter save/collaboration snapshots. |
| Clipboard | Controller capture/publication/cut/paste lifetime exists. Wire platform encoders/readers and inherited style/plain-text serialization. |
| Undo/redo and collaboration | Page currently also owns `createHistory` HTML snapshots and synchronous `collabRead`/`collabWrite`. Migrate these together with browser undo, so neither can overwrite pending shared work. |
| PDF, geometry, focus and editability | Rendering/OS services remain host responsibilities; PDF requires a captured document revision. Editability must be rechecked after asynchronous operations. |
| Retirement | Rich surface teardown is currently synchronous. Register controller disposal with the existing awaited editing retirement path, as Text does; do not discard its promise in capability disposers. |

This audit is an integration checklist, not completion evidence. Native rich-text
admission remains unsupported until the shared commands and host realization
satisfy the production contract and Page journeys are verified.

Validation of implementation head `99f3cbda4`: the full `bun run test` suite
passes 7,055 tests with 45 conditional skips, zero failures and 152,946
assertions across 829 files (`/private/tmp/yore-rich-99f3-full.log`). This is
repository regression evidence; conditional native skips do not establish
physical HID/IME, VoiceOver or native Page acceptance.

### Await Page's initial collaboration snapshot

Page host sharing now seeds from `checkpointHtml()` instead of a synchronous
`getHtml()` read. The existing YoreLink controller awaits binding seeding before
creating the transport. Failed seeding destroys the newly created awareness and
Y.Doc while returning the original error. Stop/close during a pending seed waits
for that work, releases those owners and rejects startup before room creation.

The Page binding remains the existing coarse HTML/Y.Text synchronization model;
this does not establish rich multiuser cursor support or asynchronous live-update
ordering. Its synchronous push/remote-apply hooks still need migration with the
shared document owner. The production binding was extracted for direct Yjs tests:
a deferred checkpoint publishes only its captured snapshot, the next push diffs
from that snapshot, remote observation still applies, and rejected capture emits
no stale HTML. A browser probe verifies four close-during-seed checks without
joining a room: wait, cancellation, document destruction and completed stop.

### Ordered live collaboration checkpoints

Page local sharing updates now capture `checkpointHtml()` at each request and
publish in request order, including when checkpoint promises resolve out of
order. Publication suppresses its own Y.Text observation instead of comparing
against a potentially newer synchronous editor value. A remote observation
invalidates previously captured local updates; those operations explicitly
reject instead of overwriting the newer remote HTML. Capture failures retain
identity and do not poison the next publication.

Unobserving retires the binding and awaits all admitted captures; late results
cannot publish. The shared YoreLink lifecycle awaits this retirement before
releasing transport/document owners and returns the same retirement promise to
concurrent callers. `pushLocal` returns the publication promise, with a logging
observer for existing fire-and-forget callers. Six binding tests (16 assertions)
and seven browser checks cover ordering, remote invalidation, failure/retry and
awaited retirement. Browser verification uses actual Yjs with held checkpoints,
without a transport or room.

Remote application still uses the existing synchronous `collabWrite` and coarse
HTML synchronization. Revision-bound shared remote transactions, rich CRDT
semantics and remote cursors are not implemented by this change.

### Revision-bound remote document admission

The shared session now accepts `receive-document` only through a revision-bound
request. It uses the existing admission policy and rejects during composition;
a stale update or policy failure leaves the owner untouched. Read-only peers
may receive a remote snapshot without gaining permission to type locally.
Equivalent admitted HTML is a no-op, retaining source bytes, exact structural
selection, pending formatting and history. An actual replacement establishes a
new history baseline, clears local undo/redo and pending typing overrides, and
retains directional flat selection offsets clamped to the new document. Old
structural paths/bidi geometry do not survive a different tree. This is coarse
snapshot adoption, not semantic CRDT position mapping.

The rich suite passes 129 tests/1,358 assertions. Six browser worker/projection
checks cover rendered admission, the new baseline, clamped directional
selection, stale rejection, unchanged presentation after failure and undo not
restoring old local content. Lint, formatting and typecheck pass. Production
Page remote application still needs to route through this command when the
retained rich-editor ownership migration lands.

### Shared paragraph/heading formatting

The owner now accepts ordered or revision-bound `format-block` intentions for
P/DIV/PRE/H1–H6 leaf paragraphs. It retags the existing tree instead of flattening
inline content, preserving authored attributes, links and exact structural
selection. Ranges format intersecting leaf paragraphs in one history step;
collapsed selection uses the exact structural caret, including empty table-cell
paragraphs. Repeating an already satisfied command preserves source and redo.

This is not yet the full browser formatBlock behavior: root inline content,
bare list items and mixed ranges needing paragraph normalization explicitly
reject. List/table structural containers are never retagged as headings. These
normalization cases remain required before production toolbar migration.

The rich suite passes 132 tests/1,370 assertions. Five real browser
worker/projection checks pass for rendered heading changes, directional
selection, one undo, exact-source restoration and no-op redo retention. The
retained owner integration audit still requires migrating all remaining toolbar
commands before replacing the browser formatting/undo owner.

### Selected paragraph normalization

Paragraph formatting now wraps selected root inline runs, bare list-item text,
cell text and mixed-container inline runs before retagging. It preserves list
and table containers and maps both selection endpoints through new wrappers,
including empty documents/cells and container-boundary carets. Normalization and
formatting remain one undo step with exact original-source restoration.
Root BR separators delimit runs: formatting `one<br>two` on its first line now
produces `<h2>one</h2>two`, matching the measured browser behavior; a container
caret after the BR formats only the following line. Inline wrappers containing
nested line breaks/block boundaries still explicitly require splitting.

The browser comparison also exposed an outstanding parity decision: Chromium
formats bare `<ul><li>one</li></ul>` by wrapping the list in H2, while the shared
model currently creates H2 inside the LI to retain list structure. Production
still uses its existing behavior; this difference must be reconciled during
cutover, not claimed as already compatible.

The rich suite passes 136 tests/1,383 assertions. Nine browser worker/projection
checks cover root lines, mixed root text and list-item content, one undo and
exact-source restoration. Additional tests cover empty cells, nested list
preservation, remapped directional offsets and the after-BR caret.

### Nested inline line splitting

Selected inline runs can now lift nested BRs through inline ancestry before
paragraph normalization. Text nodes retain identity; split wrappers retain links,
styles and emphasis, while only the first piece retains an authored ID. Both
text and element-boundary selections are remapped, including a caret after a
nested BR and a root end caret. Normalization still commits as one transaction;
undo restores the original source exactly. Inline ancestry containing block
containers remains an explicit unsupported split case.

The rich suite passes 139 tests/1,391 assertions. Twelve browser projection checks
pass across the existing root/list cases and a nested emphasized line. Browser
comparison found Chromium duplicates an authored span ID when formatting its
first line; shared splitting deliberately retains a single ID. On the second
line Chromium also retains the BR inside the preceding formatting wrapper,
whereas shared normalization lifts it between the split wrappers. These markup
and potential layout differences remain part of production parity review.

### Valid paragraph splitting around explicit lines

Formatting one line inside an existing paragraph now splits that paragraph into
sibling blocks before retagging the selected line. Inline content and attributes
remain with their pieces; IDs remain unique. Empty paragraph pieces receive BR
caret targets so blank lines survive the split. Reapplying the existing tag is a
no-op that retains original source/line breaks. Tests verify serialization can
be reopened without the HTML parser changing the result and that undo restores
the exact original document.

This deliberately avoids a measured Chromium behavior: its formatBlock creates
an H2 inside P when selecting the first line of `<p>one<br>two</p>`. That DOM
serializes to invalid paragraph nesting, which reparses differently. The shared
result is `<h2>one</h2><p>two</p>`. Production continues using the existing
browser owner; this canonical representation is recorded for cutover review.
The rich suite passes 142 tests/1,399 assertions, and fifteen browser
worker/projection checks pass across normalization fixtures including the
existing-paragraph case.

### Shared paragraph alignment

Ordered and revision-bound `align-block` commands now apply left/center/right/
justify alignment through shared paragraph normalization and history. Alignment
retains existing paragraph tags and BRs; it can normalize bare list/root text
without retagging structural containers. A repeated satisfied command preserves
source and history. The persisted-style boundary removes only text-align
declarations, keeps unrelated CSS syntax and declarations, and matches the
winning inline priority so an important text-align or all reset cannot defeat
the requested alignment. One transaction retains the directional selection and
exact-source undo.

The rich suite passes 145 tests/1,407 assertions. Five real browser checks verify
computed center alignment, retained color and BR, a single undo entry, no-op
revision stability and exact source restoration. Production toolbar wiring and
native rich rendering remain outstanding.

### Paragraph commands at container boundaries

Formatting/alignment now resolve exact element-boundary carets that have no
paragraph ancestor, such as a root position between two P nodes. They prefer
the first paragraph after the boundary and fall back to the last paragraph
before it, within that same container. The structural caret itself is retained;
resolving the toolbar target does not move selection into a text leaf. Tests
cover root start/middle/end positions and a table-cell boundary without editing
the other cell.

The rich suite passes 147 tests/1,415 assertions. Seven browser checks pass,
including computed alignment of the following paragraph and preservation of the
live DOM root-boundary selection. Production toolbar ownership is unchanged.

### Confirmed paragraph toolbar state

Worker snapshots now carry a validated `paragraphFormat` (tag and physical
alignment). The query reuses the same selected-paragraph resolver as formatting,
including directional ranges and root-boundary carets. CSS inheritance, legacy
alignment/direction attributes, logical start/end and important resets resolve
in the existing platform persisted-style module. Context-dependent CSS and
automatic direction remain null instead of being reported as left-aligned.
Reading this state does not normalize or mutate the document.

The rich suite passes 150 tests/1,428 assertions, including a real worker journey
through alignment, heading changes and undo. Eight browser checks match the
confirmed alignment to computed styles while retaining the selection and history
checks. The first typecheck correctly rejected raw style access in the GUI query;
resolution moved below the existing platform boundary, without changing its
budget. Production toolbar wiring is still outstanding.

### Shared list creation and paragraph-containing item entry

`create-list` groups adjacent selected paragraphs into UL/OL with LI children,
within each existing parent. It retains paragraph tags, attributes, inline
content and remapped structural endpoints in one Bulleted/Numbered list undo
entry. Cross-cell selections create separate lists inside the cells; they never
pull paragraphs out of the table. Requesting the current list kind is a no-op.
Conversion/extension of existing lists still explicitly rejects pending the
separate list conversion/removal commands.

Enter in an item containing one paragraph now splits the LI, retaining the
paragraph structure. The integration test caught flat caret positions placing
subsequent text between LI elements; split and list-exit operations now retain
an exact insertion point inside the new block's inline ancestry. Empty exits
place their BR caret target inside retained paragraph formatting.

Five browser journey checks pass: two typed list items, caret inside the second
paragraph, empty-item exit, retained list content, and stable serialized HTML.
List conversion/removal, indentation and multi-paragraph-item entry behavior
remain required before production toolbar migration.

### Whole-list type conversion

The shared list command now converts existing lists when all their direct items
are represented by the selection. Conversion retags the original lists without
publishing temporary paragraph normalization, preserving bare items, nested
lists, inline content, IDs and selection. Kind-specific list attributes (start,
reversed, type) are removed when changing kind; undo retains the complete original
source. Partial-list conversion and mixed list/non-list extension still reject
atomically pending splitting/merging. Authored CSS marker overrides are retained
and remain part of the outstanding list-style behavior work.

Normalization can change child paths before nested lists. Conversion therefore
matches the existing list preorder (which normalization preserves), rather than
applying normalized child paths to the original tree. A nested conversion test
covers this distinction. The rich suite passes 158 tests/1,449 assertions; six
browser checks verify actual bullet markers, retained bare items/emphasis/ID,
removed numbering attributes, directional selection, one undo and exact source
restoration. Production list toolbar wiring remains outstanding.

### Partial-list conversion with preserved numbering

Selected items can now split an existing list into alternating converted and
untouched fragments. Items and nested content are retained, selection boundaries
are remapped through fragment expansion, and only the first fragment keeps the
original list ID. Unselected OL fragments receive the original first-item ordinal,
including reversed default starts and explicit LI value resets. Integer precision
outside the supported exact range rejects rather than silently rounding numbering.
Mixed list/non-list merging, removal and indentation remain outstanding.

The rich suite passes 160 tests/1,453 assertions; the full suite passes 7,096
with 45 conditional skips, zero failures and 153,072 assertions. Ten browser
checks pass across ordinary and reversed lists: splitting, DOM numbering values,
unique IDs, selected text and exact-source undo. The first selected-text check
failed despite correct endpoints because the temporary projection fixture's
LI nodes inherited the desktop universal user-select:none rule. Diagnostics
confirmed that rule at the leaf; the fixture now uses the existing documented
.yore-selectable class. No editor selection workaround or gate relaxation was
needed. The retained diagnostics expose both endpoint and computed-style evidence.

### List removal through the shared owner

`remove-list` removes markers from selected items, including selections spanning
ordinary paragraphs. It retains container/item identity and content in DIV
wrappers, removes list-only numbering attributes, and preserves the ordinals of
untouched ordered fragments. Selection is remapped structurally; empty removed
items retain a typing caret. A second removal outside lists is a no-op. Source
undo is exact and removal creates one history entry.

Four removal regressions cover partial numbering/attributes, whole-list identity,
mixed ordinary/list paragraphs, and empty-item typing with reopen stability.
`probeRichListRemoval` passes six browser worker/projection checks: split shape,
numbering, retained markup, visible selected text, replacement typing inside the
removed item, and exact-source undo. This is synthetic browser evidence, not
native input acceptance or production Page toolbar integration.

Validation caveat: an additional bare `bun test` run (not the configured
`bun run test` gate) completed with 7,289 passes, 72 skips and 30 failures across
880 files. Its first failure reports Page dependency inventory drift from the
prior sharing extraction (+2 dependency records and one type-only edge). The
native catalog failures include `beginContentGeneration` missing on a window
provided by an app test's mocked `toolkitApp`; other failures require isolated
reproduction before attribution. This broad run is not green and its failures
remain follow-up work; no budgets or test configuration were changed.

The configured `bun run test` gate passes: 7,100 tests, 45 conditional skips,
zero failures and 153,083 assertions across 833 files. Lint, format and typecheck
also pass. These gate results do not supersede the broader-run caveat above.

### Shared list toggles and confirmed toolbar state

`toggle-list` interprets a toolbar intention in the shared input order. It creates
or converts to the requested kind, or removes selected markers when every
selected paragraph already belongs to that kind. Each invocation has one shared
history entry. Worker snapshots now include validated `listKind` (`UL`, `OL`, or
null), resolved using temporary paragraph normalization and nearest list ancestry.
Mixed kinds/non-list paragraphs return null; querying does not publish normalized
markup. Bare items and nested lists are covered. Mixed list/non-list creation
still requires merging and remains explicitly unsupported.

The rich suite passes 168 tests/1,480 assertions. The browser toggle probe passes
six checks covering creation, conversion, removal, reversed visible selection,
confirmed-state undo and exact authored-source restoration. This remains shared
worker/DOM-projection evidence; production toolbar cutover is outstanding.

Toggle validation also passes lint, format, typecheck and the configured full
suite: 7,104 passes, 45 conditional skips, zero failures, 153,099 assertions.
The separate broad-run failures recorded above remain unresolved.

### Follow-up: native dependency inventory review

The Page inventory drift from the additional bare-test run is now resolved by
an exact source review, without rewriting the frozen inventory. The two runtime
edges are `driver.ts` and `index.ts` importing the public `sdk/std/errors.ts`
module for missing-content and retired-owner errors; the extra type-only edge
comes from the extracted Yjs sharing binding. The review pins the existing app
source hashes and preserves native Page's unsupported status. The regular
checker and all 16 inventory tests (43 assertions) pass. This corrects the earlier
blanket attribution of the dependency changes to the sharing extraction.

The native catalog child suite passes independently (17 tests, 139 assertions).
Running it together with `apps/tic80/index.test.ts` reproduces the failures: that
file's `toolkitApp` module mock reaches the real catalog imports in the shared
process. This confirms mock leakage for the catalog failures only; it does not
classify the other broad-run failures or establish native GPU/input acceptance.

### Enter in multi-paragraph list items

Paragraph Enter now splits a containing LI even when it has additional child
paragraphs. Content after the caret, including trailing paragraphs, remains in
its original document order inside the new item. Earlier paragraphs remain in
the original item. The existing structural split preserves unique IDs and the
new item's exact insertion caret. Shift+Enter still inserts an inline break.

A browser reference experiment on `<li id="item"><p id="one">abcd</p><p
id="two">tail</p></li>` at `ab|cd` produced an original item containing `ab`
and `tail`, followed by a new item containing `cd`; both LI and the split P
also duplicated IDs. The shared result intentionally preserves text order as
`ab`, `cd`, `tail`, with each original ID occurring once. This difference must
remain visible during production parity review rather than copying the browser's
reordering/identity behavior.

The rich suite passes 170 tests/1,484 assertions. Five browser worker/projection
checks pass: item content order, unique IDs, new-item caret, typing and exact source
undo. Native Page and production browser input ownership remain outstanding.

### Shared list indentation

`indent-list` moves selected items beneath the preceding unselected sibling in
one shared transaction. It reuses a trailing list of the same kind or creates a
new list with no duplicated container attributes. Original item nodes, IDs and
inline content are retained. Normalized paragraphs only identify selected items;
they are never published. Selected descendants move with their selected ancestor,
so one command cannot indent them twice. A first selected group with no preceding
item is a no-op, preserving source and redo. Structural selection endpoints are
relocated through moved items and cloned ancestors.

Four focused tests cover consecutive items, directional selection and undo,
existing nested numbering, empty-item typing, first-item no-op and selected
ancestry. Five browser worker/projection checks pass: nesting, retained formatting
and ID, reversed visible selection, replacement typing and exact source undo.
Outdent, mixed list/non-list merging, and production toolbar/native integration
remain outstanding; this is not native input acceptance.

Indent validation passes all four configured gates: 7,110 tests, 45 conditional
skips, zero failures and 153,113 assertions across 834 files. The targeted rich
suite has 174 tests/1,494 assertions. Earlier bare-test mock leakage remains
separate from these configured gate results.

### Shared list outdent

`outdent-list` lifts selected nested items one level in a single shared
transaction. Leading nested content remains in its parent; trailing nested
fragments and following paragraphs move after the lifted item's original content,
preserving document order. Ordered fragments retain their original ordinals and
only the first surviving fragment keeps the original list ID. Top-level outdent
removes selected markers while retaining nested subtrees. The shared item targeting
and structural selection relocation are now factored with indentation; list
conversion and outdent also share exact ordinal calculation.

Selections combining independently selected top-level and nested items still
reject before mutation; this needs combined conversion before production parity.
Five tests cover directional selection, numbered fragments, following paragraphs,
consecutive items/subtrees, top-level removal, empty-item typing and atomic mixed-
depth rejection. Six browser outdent checks pass, as do all five existing indent
checks after the refactor. These are worker/DOM-projection checks, not native
acceptance or production toolbar wiring.

Outdent validation passes all four configured gates: 7,115 tests, 45 conditional
skips, zero failures and 153,123 assertions across 835 files. The targeted rich
suite passes 179 tests/1,504 assertions.

### Mixed-depth outdent in one transaction

The earlier mixed-depth rejection is removed. Nested lifting prepares an
intermediate tree; top-level targets are located at their resulting structural
paths, validated after admission, and have their markers removed. Only the final
tree is published against the original revision with one `Outdent list` history
entry. A failure in a later admission leaves the owner and sequence untouched and
retains the exact thrown value.

Original ordered-list ordinals are mapped through the nested move before top-level
conversion. This avoids leaking temporary renumbering into untouched trailing
fragments when lifting inserts siblings before a removed top-level item.

The rich suite passes 181 tests/1,513 assertions. Six browser checks confirm nested
lifting, top-level removal, original trailing numbering, directional structural
selection, one published revision and exact-source undo. Production rich-editor
ownership and native Page remain outstanding.

Mixed-depth validation passes all four configured gates: 7,117 tests,
45 conditional skips, zero failures and 153,132 assertions across 835 files.

### Mixed paragraph/list creation and compatible joining

List creation/toggling now accepts a selection spanning existing list items and
ordinary paragraphs. Existing lists convert first; selected paragraphs outside
lists are grouped next. Fully selected directly adjacent lists of the requested
kind join when their only container attribute is an optional single ID. Authored
numbering/styles or two container IDs preserve separate boundaries. Joining does
not cross intervening nodes or rewrite unselected lists. These private preparation
steps publish one revision and one shared undo entry, with exact failure identity
and no partial owner changes if later admission fails.

Paragraph normalization may add explicit P wrappers to selected bare list items
when grouping the mixed selection; inline content and element IDs remain intact.
This is the same paragraph form used by shared list creation and remains part of
production layout/parity review.

The rich suite passes 185 tests/1,525 assertions. Six browser checks cover joined
items, retained IDs/emphasis, structural selection, one revision/history entry,
confirmed list state and exact-source undo. Production rich-editor ownership and
native Page remain outstanding.

Mixed-list validation passes all four configured gates: 7,121 tests,
45 conditional skips, zero failures and 153,144 assertions across 835 files.

### Shared link editing and confirmed caret context

The revision-bound `set-link` command now inserts, retargets, replaces explicit
link text, or removes a link through the shared document/history owner. URL policy
is checked before mutation; blocked URLs reject rather than publishing a link
whose href was silently removed. Retargeting retains inline content and other
attributes while setting `_blank`/`noopener noreferrer`. Explicit replacement text
replaces the link contents and leaves an exact internal typing caret.

Unlink preserves formatted descendants and unrelated attributes (using a SPAN
when those attributes need an owner), rather than flattening to text as the
current browser surface does. Structural selection remaps through an unwrapped
anchor. Link lookup honors the exact collapsed caret at a link's trailing edge;
worker snapshots contain validated current-caret link information. This prepares
context menus/dialogs but does not yet migrate their production retained ports.

Six document/session tests cover escaping, typing, retarget/unlink, directional
selection, trailing-edge affinity, explicit replacement, URL rejection, stale
revisions and read-only guards; a real worker test verifies confirmed link state.
The rich suite passes 192 tests/1,546 assertions. Six browser checks pass for
retargeting/unlinking with preserved formatting, ID, caret and exact source undo.
Native rich rendering and production rich-editor ownership remain outstanding.

Link validation passes all four configured gates: 7,128 tests,
45 conditional skips, zero failures and 153,165 assertions across 836 files.

### Shared font family and size choices

`font-choice` applies a family or the existing seven-level size choice to selected
text, or records a caret override for later typing/composition. Range formatting
wraps only mismatching selected text leaves, preserving links, IDs, surrounding
inline structure and directional selection. Matching authored CSS, expanded font
shorthands and legacy FONT attributes preserve source/history as no-ops. Names
are serialized as literal CSS strings (or recognized generic families); malformed
names and out-of-range sizes reject before changing document or pending state.

The platform resolver handles inherited choices, inline priority, legacy FONT
hints, code-font defaults, and quoted generic names. Relative/context-dependent
values stay unknown for comparison. Browser inspection verified that `revert`
removes legacy FONT hints while `revert-layer` retains them; regressions cover
that distinction. Pending family/size values use the existing shared composition
path, including cancel and one-entry commit history.

Seven focused tests cover range formatting/no-ops, inherited importance, caret
choices, composition, validation and cascade distinctions. Six browser checks
pass for computed family/size, selection, retained links, repeated-command no-op
and exact-source undo. These commands still need production font-picker wiring;
native Page is not yet admitted.

Font-choice validation passes all four configured gates: 7,135 tests,
45 conditional skips, zero failures and 153,189 assertions across 837 files.

### Semantic text color through shared editing and composition

The in-progress `text-color` command validates and copies ThemeColor values for
selected text or future typing/composition. The document stores semantic JSON in
`data-yore-text-color`; only the DOM projection lowers it through the existing
CSS color serializer. Native rendering can consume the same semantic value.
Invalid persisted metadata rejects during admission, before publication.

Two earlier approaches failed architecture gates: duplicating theme-variable
spellings in shared code, and importing the DOM serializer into the shared owner.
Neither exception is retained. No vendor code or gate budgets change.

The browser surface also realizes these attributes on import and removes them
from an export clone while producing standalone HTML with resolved colors.
The live document is never mutated during export. A browser probe caught attribute
reordering in an earlier remove/restore implementation; cloning fixes it. Imported content is parsed before replacing the live document so a
malformed color cannot erase existing content.

Color and font choices share structural run formatting. Explicit inherit reset
remains unsupported. Production color-picker wiring and native rich rendering
remain outstanding. The focused rich suite passes 205 tests/1,590 assertions.
Browser probes pass all six worker/color checks, five import/export checks and
six font regression checks. These are browser-driven synthetic checks, not
production Page integration or physical native IME acceptance.

All four configured gates pass for the semantic-color implementation: 7,141 tests,
45 conditional skips, zero failures, 153,208 assertions across 838 files. The
subsequent additional reopen assertion passes in the focused suite (205 tests,
1,590 assertions). No native rich-text acceptance is claimed.

### Awaited production document admission

The retained editor now exposes `loadHtml`, whose task returns confirmed admitted
HTML after presentation. Page awaits it for file reads and supplied initial
content, then checks owner lifetime before establishing its persistence baseline.
The DOM backend currently completes admission synchronously; this receipt permits
the shared worker to become the owner without racing startup or save. Legacy
synchronous history/remote replacement remains to migrate.

A toolkit test verifies delayed completion and exact failure identity. A real
Page/VFS browser probe injects delayed/failing load receipts: open waits, source
bytes stay unchanged, successful admission does not rewrite unchanged source,
failed open preserves the exact failure and bytes, and its window is removed.
All six checks pass, as do eight save/close/reopen checkpoint checks. This is
injected scheduling evidence, not physical input or native Page acceptance.

The reviewed Page source hash is updated for these two load sites. Imports,
dependency counts and native capability admission are unchanged.

All four configured gates pass: 7,142 tests, 45 conditional skips, zero failures,
153,213 assertions across 838 files. The frozen native inventory check also
passes with 94 apps and 2,327 evidence records.

### Semantic caret decorations and scripts

The shared session accepts explicit `typing-mark` intentions for underline,
strike-through, subscript and superscript at a collapsed caret. Pending marks
apply through the existing typing/composition path. Removal splits inherited
semantic wrappers around inserted text; enabling subscript or superscript clears
the opposing pending mark and removes its inherited wrapper on that text. The
surrounding text, links and unique IDs remain intact. Preview stays outside
committed bytes/history; commit is one transaction and undo restores exact source.

This implements semantic HTML marks. CSS-derived decoration removal, implicit
toggle state and production toolbar/input routing remain outstanding. In
particular a retained author CSS decoration is not cleared by removing a U tag.
This command must not be presented as complete effective-format parity.

Three tests cover cancel/commit history, inherited underline removal through a
link, selection and exclusive script switching. Seven real worker/browser checks
verify provisional bytes, actual computed decorations/script alignment,
neighboring text, caret, one-entry undo and exact-source restoration. These are
synthetic browser checks, not physical IME or native Page acceptance.

All four configured gates pass for this step: 7,145 tests, 45 conditional skips,
zero failures and 153,224 assertions across 839 files.

### Inline CSS decoration removal

Underline/strike removal now recognizes valid inline text-decoration shorthand
and longhand declarations with their importance/order. Selected inline carriers
split around the affected text, retain their tag/link/attributes, and receive a
line-only override that preserves other decorations, color, style and thickness.
An authored `none` on U no longer masquerades as an active underline when adding
a new one. Repeating an already-satisfied removal preserves state/revision and
structural selection. Unknown variable/global-context values reject removal
before publishing any change.

This extends both range editing and caret/composition insertion. It does not yet
remove a partial range's decoration introduced by a block ancestor; existing
structural splitting rejects that case. Stylesheet/class-derived decorations and
full effective script/toggle state remain outstanding.

Four regressions cover inline priority, repeated removal, links, inherited CSS
none, unresolved rejection and undo. Six worker/browser checks confirm actual
paint (underline removed, red wavy strike retained), unchanged neighboring
underlines/links, one undo entry and exact source. The seven earlier semantic
caret-mark browser checks also pass. This is synthetic browser evidence only.

All four configured gates pass: 7,149 tests, 45 conditional skips, zero failures,
153,235 assertions across 839 files. The focused rich suite passes 212 tests and
1,612 assertions.

### Partial paragraph decoration removal

Removing underline/strike from part of a decorated block with inline children now
preserves that block rather than splitting paragraphs. Its remaining line stays
on the block; direct inline wrappers restore only the removed line around
unselected segments. Keeping those wrappers directly under the original block
preserves decoration font/color context even when nested text has a different
color. Other style/layout attributes remain on the block, and split inline IDs
stay unique. The edit is one transaction with directional selection and exact undo.

Nested block redistribution and authored `all` resets still reject explicitly;
stylesheet-derived formatting and production command routing remain unfinished.
The two added regressions cover partial paragraph identity/paint/selection/history
and reset rejection. Seven worker/browser checks pass for retained red wavy
strike, restored red wavy underline outside the selection, blue nested text,
unchanged paragraph geometry, selection, unique IDs and exact-source undo.
These are synthetic browser checks, not native or physical IME acceptance.

All four configured gates pass: 7,151 tests, 45 conditional skips, zero failures,
153,248 assertions across 839 files.

### Worker-confirmed decoration state and toggles

The shared `format-decoration` command now routes underline/strike intentions to
pending caret marks or range transactions. Omitted enabled values toggle the
selection-start state, independent of direction. Ancestor decoration propagation
is retained through descendant `none`; explicit caret overrides take precedence.
Workers return validated nullable `decorationFormat` alongside existing font and
paragraph state. Unknown variables, stylesheet classes, unresolved link defaults
and display-boundary contexts remain unknown; implicit toggles reject before
mutation rather than inventing an inactive state.

Four tests cover propagated lines, mixed directional ranges, unknown-context
atomicity and real-worker caret/composition/undo state. Browser comparison against
Chromium execCommand matches all four mixed underline cases (formatted/plain
selection starts in both directions), with matching confirmed state and one undo
entry. Production toolbar consumption and host input wiring remain outstanding;
this does not claim native Page or physical IME acceptance.

The retained-boundary gate caught direct style inspection in the initial shared
query implementation. CSS interpretation now lives in the existing platform
resolver; the GUI query consumes semantic states only. No gate exception or
vendor change was made.

All four configured gates pass: 7,155 tests, 45 conditional skips, zero failures,
153,266 assertions across 840 files. The four browser comparison cases remain
matched after the boundary correction.

### Worker-confirmed script state and toggles

`format-script` now applies subscript/superscript through shared caret or range
editing, with exclusive pending scripts and one transaction when replacing the
opposite range mark. Worker snapshots include validated nullable `scriptFormat`.
Decoration and script queries share selection-start/exact-caret ancestry traversal;
style interpretation stays in platform resolvers. Authored positioning, classes
and conflicting nested scripts remain unknown and implicit toggles reject them.

Three regressions cover reversed-range script switching, IDs/history/undo,
unknown-positioning atomicity and real-worker caret composition/cancel/undo state.
Six browser comparisons match Chromium for formatted/plain selection starts and
opposite-script replacement, each in both directions. Confirmed initial state and
one-entry undo also match. Production toolbar/input wiring, native rich layout,
and physical IME acceptance remain outstanding.

All four configured gates pass: 7,158 tests, 45 conditional skips, zero failures,
153,283 assertions across 841 files.

### Existing toolbar vocabulary through the shared controller

`RichEditingController.format` now translates the retained rich-text format
commands into the same ordered worker input queue used by editing. This covers
font/decoration/script toggles, alignment, list toggles/indent/outdent, headings,
font family/size and history. Paragraph and font arguments validate before
admission. Raw CSS foreColor and unqualified cut/copy reject explicitly; callers
must use semantic ThemeColor input or the existing awaited clipboard transfers.
The controller uses its existing worker and history.

Two real-worker controller tests verify concurrent command ordering, confirmed
state, undo/redo, invalid-input nonmutation, read-only rejection and disposal.
An initial async rejection-matcher test timed out; an instrumented rerun using
direct awaited failure capture completed every rejection and disposal stage.
No runtime workaround or timing budget was added.

Five browser checks pass for rendered formatting, confirmed worker state,
ordered history, backward structural selection and exact-source undo. The probe
reads selected document content rather than Selection.toString because the
temporary host transforms heading text to uppercase. Production retained ports
still need to call this controller; native rich rendering remains outstanding.

The first full configured test run had one Wren semantic-token timing failure:
after-edit median 31.9 ms exceeded cold 20.5 ms. The isolated unchanged test passed
(cold 20.5 ms, after-edit 10.2 ms; nine tests/155 assertions). The full gate was
rerun unchanged, with no CI flag or relaxed budget. Its result is recorded below.

The unchanged full rerun passes: 7,160 tests, 45 conditional skips, zero failures,
153,305 assertions across 842 files. Lint, formatting and typechecking also pass.

### Mounted shared rich-editor ownership

The widget kernel now exposes a host attachment port for one rich editing owner
per mounted widget generation. The kernel creates the existing controller,
forwards URL policy to the application's existing callback, enforces shared
read-only state, and checks lifetime before preparation and synchronous commit.
Removing the child or root retires that controller through the UI environment's
awaited retirement barrier. Old ports reject with their original retirement
failure after detach/remount, while the new generation has a fresh session.
Hosts provide detached presentation preparation and input services; they do not
own a second document. RichTextEditor.setEditable now retains read-only state in
the shared widget as well as updating the current host.

The initial host type graph reached parser implementations and failed the
calculator/native import check. Rich editing requests, inputs and worker snapshots
now have a pure data contract; implementation modules re-export their prior type
names where needed. The controller/transport import that contract, and font-family
validation stays with worker admission. No vendor code, import budget or gate
exception changed. The corrected import graph check passes.

Four real-worker mounted tests cover duplicate attachment, read-only enforcement,
root and child retirement, remount, stale-port identity, cancellation during host
preparation, awaited host retirement and exact URL-policy failure identity.
The focused rich suite passes 227 tests/1,701 assertions. Production browser Page
load and save/close/reopen probes retain all fourteen passing checks.

This establishes the mounted ownership seam; production DOM rich input/commands
still need to attach to it. Native rich rendering remains unsupported. The tests
are synthetic scheduling/worker evidence, not physical HID/IME acceptance.
All four configured gates pass: 7,164 tests, 45 conditional skips, zero failures,
153,324 assertions across 843 files.

### Existing DOM surface as a shared-owner projection

RichTextSurface can now transfer authority explicitly before asynchronous work,
prepare an admitted tree off the mounted document, and commit it with the shared
structural selection. It exposes revision-bound structural selection observations
and suppresses projection echoes. The existing surface handles the rendering;
there is no second rich editor shell.

In this mode browser-native editing stays disabled, and legacy document mutation,
find-wrapper mutation and HTML persistence reads reject: those paths must route
through the owner before production activation. The transfer occurs before the
first preparation begins, closing the window in which native browser input could
otherwise edit the old content during worker startup. Disposal rejects late view
operations, and the mounted owner handles awaited worker/preparation retirement.

An actual DOM surface driven through the mounted shared port passes eight browser
checks: preparation leaves old content intact until commit, rendered replacement,
backward structural selection/caret, echo suppression, legacy mutation rejection,
disabled browser mutation, stale-port rejection and confirmed persisted bytes.
This probe uses programmatic input; it does not claim native browser keyboard/IME,
production Page cutover, or native Skia rich editing acceptance.

Validation for this adapter: all four configured gates pass; the full suite
reports 7,164 passing tests, 45 conditional skips and zero failures (153,324
assertions across 843 files). The production Page load and save/close/reopen
probes also retain all fourteen passing checks. These Page checks exercise the
existing production path, not an assertion that shared input is activated.

### Mounted clipboard ownership

The mounted rich host now exposes the controller's existing copy, cut and paste
operations. The host supplies serialization/OS transfer callbacks; the toolkit
retains revision ownership and checks its current read-only state before and after
asynchronous transfer. Host ports cannot supply a permissive editability callback.
Accepted clipboard operations remain part of awaited widget retirement, and old
ports retain the same retirement failure identity across clipboard methods.

Two additional real-worker mounted tests verify that a cut whose publication
finishes after editing is disabled leaves document bytes intact, copy still works
in read-only mode, read-only paste never invokes its reader, and unmount aborts but
awaits an in-flight reader. The six mounted tests pass 32 assertions. These tests
use injected transfer callbacks and do not read or alter the OS clipboard.
All four configured gates pass after this wiring: 7,166 tests, 45 conditional
skips, zero failures, and 153,337 assertions across 843 files. Native clipboard and
physical IME acceptance remain separate outstanding requirements.

### Browser input receiver for the shared rich owner

The existing RichTextSurface can attach a browser textarea receiver to its mounted
shared port. The textarea contains only transient OS input and is outside the
admitted rich DOM; it does not mirror or own the document. Typing, plain deletion,
paragraph/line breaks, platform undo/redo and composition enter the same worker
queue. The surface exposes an awaited input receipt and preserves rejected input
for that receipt while reporting the original failure to its host. Its read-only
state and composition query include the receiver, and disposal removes listeners
and the receiver. Unsupported browser input kinds report an explicit error.

The mounted browser probe passes ten input checks, including composition commit,
cancellation, a composition with no update event, suppression of the immediate
post-composition insertion, one-step composition undo, and uncancelable input.
The existing eight projection checks also pass. Browser-generated typing through
agent-browser, followed by Backspace, Enter and more typing, produces exactly
`<p><b>Xhell</b></p><p><b>nextc</b></p>`; Command-Z removes the final typed character
through shared history. The initial Backspace experiment exposed that an empty
textarea emits no deletion beforeinput; explicit key admission fixes that case.
The complete fixture screenshot was inspected at
`/private/tmp/yore-rich-input-receiver.png` (temporary local evidence).

These are browser automation and synthetic composition observations, not physical
HID/IME acceptance. Production Page is still on its previous path. Pointer and
keyboard navigation, painted caret/selection, IME candidate geometry, accessibility,
and browser clipboard events still need to attach to the shared rich owner before
production activation; the receiver alone does not claim those capabilities.
All four configured gates pass for the receiver: 7,166 tests, 45 conditional skips,
zero failures, 153,337 assertions across 843 files. The fourteen production Page
load/save/close/reopen regression checks also pass.

### Ordered host selection and browser horizontal navigation

The mounted owner now accepts a host selection resolver inside its existing input
queue. It runs after earlier input has been presented, validates the result against
that revision, and admits the selection before later typing. Read-only widgets
permit selection. Resolver failures retain their identity; disposal aborts and
awaits an accepted resolver, and stale mounted ports retain their retirement error.
Two real-worker tests exercise ordering, read-only selection, failure recovery and
retirement. The mounted suite passes eight tests and 45 assertions.

The browser receiver routes plain left/right arrows and Shift extension through
that operation. Its existing surface resolves visual movement with the browser's
paragraph layout, rather than equating visual direction with increasing UTF-16
offsets. Six comparisons against an editable Chromium reference agree for Latin,
emoji clusters and mixed-direction text. Platform Select All also uses the shared
queue and selects the structural document. Browser-generated arrow/Shift input
followed by typing replaces the expected selection.

Select-all typing exposed a distinction between DOM Range insertion and keyboard
replacement: collapsing at the ancestor after deletion lost the first run's typing
context. Keyboard replacement and composition now retain the start context while
programmatic Range replacement keeps its previous collapse semantics. Whole-document
replacement across one and two paragraphs preserves the first bold run, commits one
undo entry, and restores exact original bytes on undo. An existing reverse-selection
test expected plain text at that boundary; Chromium's existing editing behavior
confirmed the corrected bold result before that expectation changed. The focused
rich suite passes 232 tests and 1,739 assertions.

The browser-generated Select All/typing journey now produces `<p><b>B</b></p>`.
The complete temporary fixture screenshot is `/private/tmp/yore-rich-navigation.png`.
This remains staged input integration: native rich navigation, vertical/word/line
movement, pointer selection, caret paint, IME candidate geometry and production
Page activation are still outstanding. No physical HID/IME acceptance is claimed.
All four configured gates pass: 7,169 tests, 45 conditional skips, zero failures,
153,362 assertions across 843 files. The eighteen existing input/projection checks
and fourteen production Page load/save/close/reopen checks retain their passing
results after these changes.

### Browser caret and pointer receipts

The browser receiver now paints its native blinking caret at the admitted DOM
caret, with its text transparent because composition text belongs to the shared
projection. It inherits the caret's font context and uses the existing projective
coordinate helper to position the OS receiver in the host plane. Four zero-size
geometry probes live outside the document tree and retire with the receiver. A
range selection hides the insertion caret and retains browser selection painting.
Generic textarea focus chrome is suppressed. Scroll and resize observations refresh
the measured geometry without changing document state.

Pointer down captures the presented revision; pointer up submits the observed tree
selection against that exact revision and returns focus to the receiver. A tree
replacement during the gesture rejects instead of applying the old points to the
new tree. The rejection reaches the awaited input receipt and original failure
callback. Pointer listeners retire with the surface.

Browser-generated click/type and drag/type journeys pass: dragging over `X` in
`Xc` selects offsets 0–1, hides the caret, and typing `R` yields `<p><b>Rc</b></p>`.
The first drag attempt failed because the bare fixture was routed as desktop
background and the desktop captured its pointer. Pointer/default-prevention tracing
identified that routing; the fixture now explicitly isolates its unregistered DOM
host from desktop background dragging. This is surface evidence, not production
retained-window routing acceptance. No production desktop routing was bypassed.

The durable geometry probe passes identity, 1.5× scale, and rotation-plus-scale
comparisons within 0.1 px; the observed rotation delta was under 0.03 px. It also
verifies stale-pointer rejection without document/selection revision changes.
Full screenshots were inspected at `/private/tmp/yore-rich-caret.png`,
`/private/tmp/yore-rich-pointer-selection.png`, and
`/private/tmp/yore-rich-rotated-caret.png`. Existing input, projection, navigation
and fourteen Page load/save/close/reopen browser checks pass.

A boundary with no measured line box currently hides the caret; empty-block/new
blank-document placement still needs implementation and verification. Scroll
clipping/reveal, production window integration and physical IME candidate acceptance
remain outstanding. These browser tests do not establish native Skia realization.
All four configured gates pass for this change: 7,169 tests, 45 conditional skips,
zero failures, 153,362 assertions across 843 files.

### Initial structural caret in empty documents

Opening `<p></p>` previously left only flat offset zero, which resolved to the
fragment root; first typing produced `X<p></p>`. A leading empty paragraph before
nonempty text was skipped. The shared owner now preserves the first editable
structural boundary when the ordinary offset mapping would choose a different
container. Empty inline formatting and table cells retain their context too. The
boundary and path are immutable; no placeholder bytes are inserted into the source.
Receiving a remote empty document applies this boundary after clamping the old
selection, rather than retaining an obsolete structural path.

Typing and composition tests cover empty paragraphs, empty bold wrappers, leading
empty paragraphs and comment-only paragraphs. Each edit is one history step and
undo restores the exact source. Existing cell tests now recognize that the first
cell is already selected on open; selecting that same cell is correctly a no-op.
The distinct-empty-cell test still exercises multiple actual structural transitions
at the same flat offset. A receiving-document test verifies clamping, immutable
paths, typing and exact undo.

The mounted browser probe passes twelve source/typing/undo checks across an empty
fragment, an empty paragraph, an empty bold paragraph and a leading empty paragraph.
This fixes document ownership, not the remaining empty-line drawing gap. Measured
Chromium ranges and empty container boxes have zero height in all four empty
contexts; the current receiver therefore still hides the caret there. A measured
empty-line realization is still needed before production activation.
All four configured gates pass: 7,171 tests, 45 conditional skips, zero failures,
153,413 assertions across 843 files. The focused rich suite passes 234 tests and
1,790 assertions. Existing navigation/input/projection and fourteen production Page
load/save/close/reopen browser checks also pass.

### Measured empty-line caret

Empty element boundaries and empty text nodes now obtain their glyph box from a
synchronous zero-width text probe in the actual formatting context. The probe is
removed in `finally` before returning to the event loop; it is never sent to the
worker or saved. Existing nonempty ranges continue using their own measured box.
This supplies browser font metrics without assuming a fixed height or adding a
persistent placeholder to the admitted tree. Hidden/unmeasurable contexts still
produce no painted caret rather than an invented geometry result.

The four empty-document cases each pass six checks: original source, typing, exact
undo, DOM child identity after measurement, visible caret geometry, and suppression
of selection echoes. A throwing measurement probe verifies exact error identity,
restored markup, absence of leaked probe nodes, and the controller's latched
presentation failure. Existing geometry, input/projection and fourteen production
Page persistence checks pass. The focused empty bold-paragraph screenshot was
inspected in full at `/private/tmp/yore-rich-empty-caret.png`; it shows the native
caret, not merely a nonzero geometry receipt.

This supersedes the earlier zero-height empty-caret gap for the verified browser
cases. Scroll clipping/reveal, production retained-window/Page activation, native
Skia rich realization, and physical IME candidate acceptance remain outstanding.
All four configured gates pass: 7,171 tests, 45 conditional skips, zero failures,
153,413 assertions across 843 files.

### Browser viewport clipping and caret reveal

The OS input receiver now lives in a layer clipped to the rich surface's viewport.
It still sits outside the admitted document tree. Carets outside a clipped axis are
hidden and their invisible receivers kept within the viewport; partially visible
carets are clipped. The layer prevents even oversized glyphs from enlarging the
surrounding window's scrollable overflow. Viewport positions use the same measured
host plane as the receiver, preserving the existing transform behavior.

Accepted browser input and explicit focus reveal the caret through the viewport's
scroll offsets. Input completion also handles no-op/boundary operations that do not
rebuild the projection. Scroll/resize refreshes do not reveal, so manually scrolling
away from the caret remains stable. Direct/remote document presentations do not
reveal merely because the receiver has focus. Pointer release restores focus without
first revealing the old selection while its new receipt is still pending. Tall
lines align their leading edge rather than oscillating between impossible top and
bottom visibility requirements.

The durable browser probe passes twelve checks covering vertical and horizontal
clipping/reveal, typing, navigation, partial clipping, manual and remote scroll
preservation, tall-line stability and containment of outer scrollable overflow.
Scale/rotation geometry and all empty-document checks also pass. Browser-generated
`Z` input on the last line produced `line 19Z` and scrolled the viewport to 362 px.
The complete screenshot with scrollbar hiding disabled was inspected at
`/private/tmp/yore-rich-scroll-caret.png`. Switching the driver setting restarted
its first session; that empty capture was discarded and the fixture reopened before
the recorded capture. Input/projection, failure-cleanup and fourteen production Page
persistence checks pass.

All four configured gates pass: 7,171 tests, 45 conditional skips, zero failures,
153,413 assertions across 843 files. This is the main browser rich viewport;
production Page activation, remaining navigation/clipboard integration, nested
content clipping, native Skia realization and physical IME acceptance remain open.

### Browser paste admission

The shared browser receiver now consumes ClipboardEvent paste, captures HTML/plain
text synchronously, and sends those bytes through the worker's ordinary input
queue. Rich HTML is preferred; Shift-paste uses plain text with normalized line
breaks. Read-only receivers do not admit a mutation, and the shared owner also
checks editability. Empty content leaves the selection/document untouched. File-only
clipboard insertion remains explicitly unsupported. The receiver consumes the event
so a document-level native paste handler cannot mutate its transient field or
insert a second copy. Production application paste policy integration remains part
of the eventual Page cutover.

The first implementation reused the asynchronous OS-read transfer path. A real
worker/browser ordering experiment showed why that was wrong for already available
event bytes: following typing could overtake paste and make its revision stale.
Captured paste is now an immediate shared intention, like captured typing. Actual
asynchronous clipboard reads retain the existing revision-guarded transfer contract.
A mounted worker test proves paste/typing ordering, separate undo steps and read-only
rejection. The mounted suite passes nine tests and 50 assertions.

Eight browser paste checks pass, including HTML/script admission, rich formatting,
plain-text newlines, undo, empty input, read-only handling and immediate following
typing. The event payload is mutated after dispatch to verify the receiver does not
reread expired clipboard data. The full screenshot at `/private/tmp/yore-rich-paste.png`
was inspected: admitted italic paste remains inside the original bold run. Existing
input/projection, twelve scroll checks and fourteen production Page persistence
checks also pass. These are injected ClipboardEvent tests; the OS clipboard was not
read or written, and physical paste acceptance is not claimed.

Browser copy/cut still need deferred OS publication and rich fragment serialization;
native rich clipboard realization and production Page activation remain unfinished.

### Modified horizontal navigation

The browser receiver now routes word movement/extension, line boundaries and
Home/End through the same ordered host-selection resolver as character movement.
Mac Option-arrow moves by word, Command-arrow reaches a visual line boundary,
Home/End reach document boundaries, and Control-A/E use the existing shared key
alias interpretation for line boundaries. Other platforms use Control-arrow for
words and Control-Home/End for document boundaries. Shift retains the anchor.
The browser supplies visual selection geometry; the shared owner admits the
result before following input. No document mutation is delegated to contenteditable.

Fourteen macOS Chromium comparisons against a native contenteditable reference
pass (character, emoji, bidi, word and boundary cases). Browser-generated
Option-Shift-Right selects offsets 4–7 in `one two three`; following typing produces
`<p>one replaced three</p>` without a reported failure. The complete screenshot at
`/private/tmp/yore-rich-word-selection.png` was inspected and shows only `two`
selected. This is automated browser input, not physical HID acceptance. The
non-Mac mappings and vertical/sticky-column navigation still need browser acceptance.

### Shared paste policy callbacks

The shared receiver now invokes the existing surface `onPaste` policy with captured
plain text, HTML and Shift state before admitting a worker paste. Handlers registered
before or after shared input attachment participate; disposal removes them. The first
non-default decision wins, allowing cancel, plain-text replacement or HTML replacement.
Replacement HTML still enters the mounted worker sanitizer. Read-only input invokes
no policy and performs no edit. A per-paste alternate sanitizer is explicitly rejected
in shared mode: the mounted document policy remains authoritative.

The expanded browser paste probe passes twelve checks, including cancellation with
no revision change, captured policy bytes, newline-preserving text replacement and
sanitized HTML replacement. A separate three-check failure probe confirms that a
throwing policy prevents native paste, preserves exact error identity through the
failure callback/flush, and leaves document source and revision unchanged. The full
`/private/tmp/yore-rich-paste-policy.png` screenshot was inspected: the replacement
italic run remains within the original bold run, without the supplied script text.
These use injected ClipboardEvents, not the OS clipboard. All four repository gates
pass (7,172 tests passed, 45 conditional skips). Production Page still needs shared
post-edit notifications/history routing before activation; this does not claim cutover.

### Shared input notifications

The existing surface `onInput` subscription now receives shared receiver input after
its worker operation and host presentation succeed. Typing, deletion, breaks, paste,
undo/redo and composition commit retain Input Events-style operation labels. Preedit
and composition cancellation do not emit persistence notifications, nor do rejected
operations or completions after receiver retirement. Subscribers can be removed and
are cleared on disposal; no synthetic DOM mutation event is dispatched. These are
acknowledged input intentions, not a document-difference feed (an accepted no-op may
still notify). Programmatic worker commands continue to require their caller's own
save routing.

Ten browser checks pass for asynchronous delivery, visible content at notification,
composition preedit/commit/cancellation, undo, unsubscription and rejected input with
exact failure reporting. This connects the surface event contract; Page is still on
the legacy production adapter, and its snapshot history and programmatic command
routing remain to be migrated before activation.

Final verification for notification delivery: all four repository gates pass,
7,172 tests passed / 45 conditional skips. The final-source browser run also passes
all twelve paste checks and ten existing typing/composition checks.

### Shared source checkpoints through the retained command

The retained `checkpoint-html` command now delegates to the surface checkpoint
method. In browser-owned mode it still captures synchronous serialized content.
In shared mode it captures the owner's flush boundary immediately, awaits the
accepted worker/presentation work, and returns `current.source`. It never serializes
provisional composition or the displayed DOM. Retired surfaces reject. Shared
standalone export remains explicitly unsupported until snapshot-based theme-color
resolution is connected; it does not return provisional view bytes as a fallback.

Seven shared browser checks pass: exact authored bytes, independently ordered save
boundaries, visible provisional text excluded from the checkpoint, cancellation,
source-exact undo and retired-surface rejection. Production Page regression probes
pass all eight save/close/reopen checks and six awaited-load/failure checks. This
connects the persistence command seam but does not activate the production shared
editor or complete native realization.

Checkpoint verification gates: lint, formatting, typecheck and the configured test
suite pass; 7,172 tests passed with 45 conditional skips and zero failures.

### Structured export checkpoints

The retained `checkpoint-nodes` command now uses the surface checkpoint rather than
reading live DOM nodes. Shared mode captures the owner's committed snapshot, builds
a detached projection using the existing renderer, then returns the existing
plain-data export shape. Later input and provisional IME text cannot enter that
captured tree, and export does not install or select anything in the live view.
The existing DOM export walker remains browser-specific; this does not implement
native structured export or claim large-document export performance acceptance.

Host serialization is owned by the editing controller: it receives the lifetime
abort signal, preserves operation failures, and is awaited during retirement.
The mounted real-worker suite now passes ten tests / 57 assertions, including a
held serializer with intervening typing, exact failure identity, abort on unmount
and retirement blocked until that serializer settles. Nine shared browser checkpoint
checks and three production Page HTML/Markdown export checks pass. Production
shared activation and standalone shared HTML export remain unfinished.

Structured checkpoint gates: lint, format check, typecheck and configured tests
pass; 7,173 tests passed, 45 conditional skips, zero failures.

### Standalone shared HTML checkpoints

Shared standalone HTML export now uses the same lifetime-owned snapshot operation
as structured export. The host checkpoint callback is generic over its export
result, retaining the same captured-source, abort and awaited-retirement contract.
The DOM adapter projects committed content into a hidden temporary sibling with
the editor's inherited theme context, resolves live inline color values, removes
semantic color attributes from that export copy, serializes it and removes the
copy in `finally`. It does not serialize the current editing view or mutate saved
source. This supersedes the earlier explicit unsupported standalone-checkpoint gap.

Nine browser checks pass for captured text, concrete semantic/light-dark colors,
portable markup, later input retention, unchanged original source/live DOM,
provisional composition exclusion and temporary-node cleanup. Three injected
color-resolution failure checks prove exact error identity, cleanup and unchanged
source. Nine source/structured-checkpoint regressions and three production Page
HTML/Markdown export checks also pass. These are browser adapter checks, not native
export or physical IME acceptance; production shared activation remains unfinished.

Standalone checkpoint gates: lint, formatting, typecheck and configured tests pass;
7,173 tests passed, 45 conditional skips, zero failures.

### Explicit shared document loading

The retained awaited `load-html` command now delegates to a surface method backed
by the shared owner's ordered load operation. It finishes after worker admission
and presentation and returns exact loaded source. Read-only controls can load a
baseline, but active composition rejects replacement. Later typing stays behind
the load in the same queue.

An explicit `load-document` command is separate from `receive-document`: equivalent
remote markup intentionally preserves local source/history, whereas explicit load
must adopt the provided bytes, reset history and establish an initial caret. The
new session regression proves equivalent rendered markup still adopts distinct
source bytes on load. Revision-bound remote work retains its original apply path;
the ordered load operation does not make stale remote reads safe.

Eight shared browser checks pass for source identity, ordering, new undo baseline,
absence of previous history, read-only loading and composition rejection without
source loss. Six production Page awaited-load/failure checks pass. The session suite
passes 27 tests / 231 assertions. Production renderer activation and remaining
command/query routing are still unfinished.

Explicit load gates: lint, format check, typecheck and configured tests pass;
7,174 tests passed, 45 conditional skips, zero failures.

### Presented-state reads

The mounted rich port now exposes its last installed worker snapshot with the same
active-generation guard as commands. Shared synchronous HTML, offset text/length,
selection and format-state reads use that snapshot. HTML returns committed source;
offset text and selection reflect the presented editing state, including preedit.
Pending input may not yet appear in these reads, so persistence still uses awaited
checkpoints. Toolbar state no longer asks the browser's global command state about
an unrelated focused editor. Synchronous standalone export is explicitly rejected
in shared mode; its supported path is the snapshot-owned async checkpoint.

Seven browser read checks pass, including unrelated contenteditable focus, backward
selection, last-presented state while typing is pending, committed HTML versus IME
text and retired-surface rejection. Regression probes pass eight projection checks,
ten input/composition checks, nine standalone-export checks and eight production
Page save/close/reopen checks. Production shared activation still requires remaining
command/event routing and does not follow merely from these read adapters.

Presented-state read gates: lint, format check, typecheck and configured tests pass;
7,174 tests passed, 45 conditional skips, zero failures.

### Retained toolbar commands in shared mode

The existing surface formatting, semantic text-color and programmatic selection
methods now route to the attached shared owner. Formatting uses the existing
shared command mapper; unknown/clipboard-only commands retain its explicit errors.
Caret formatting and following insertText enter the same queue, and accepted work
participates in the receiver's flush/failure reporting. Programmatic absolute
selection captures the presented revision and rejects if it becomes stale.
Browser-owned mode retains its existing implementation pending production cutover.

Nine browser toolbar checks pass: range bold, active state, undo/redo, semantic
color, caret italic plus immediately following typing, and read-only rejection
without mutation. The typing assertion inspects actual computed italic style,
since the shared font model uses a styled span rather than requiring an I tag.
The complete `/private/tmp/yore-rich-toolbar.png` screenshot was inspected and
shows only the selected word bold and blue. Ten input/composition, nine checkpoint
and seven presented-read regression checks pass. These exercise retained surface
methods in the mounted fixture, not production Page toolbar activation or native
formatting acceptance.

Toolbar command gates: lint, format check, typecheck and configured tests pass;
7,174 tests passed, 45 conditional skips, zero failures.

### Atomic replacement batches

The shared owner now accepts a revision-bound `replace-ranges` command. It validates
all captured ranges, rejects overlaps and duplicate insertion points, applies the
replacements from the end in unpublished immutable states, and publishes one
transaction/history entry. Input ranges are copied before sorting. A stale revision
or any failing replacement cannot publish partial content. This is the required
engine operation for Page's current synchronous Replace All loop; the panel still
needs an awaited retained API before production migration.

The session suite passes 29 tests / 244 assertions, including different-length
replacements across inline formatting, one revision/history step, source-exact undo,
redo, overlap/out-of-bounds/duplicate validation and stale-revision preservation.
Seven browser checks pass through the actual worker/projection for rendered content,
format retention, single-step undo, redo and rejection without mutation. This does
not claim production Find/Replace integration or large-document batch performance.

Atomic replacement gates: lint, format check, typecheck and configured tests pass;
7,176 tests passed, 45 conditional skips, zero failures.

### Awaited production Find/Replace

The retained editor now exposes `replaceRanges`, returning the completed document
receipt. Shared mode uses the revision-bound atomic batch; the existing browser
mode validates all ranges with the same pure helper and applies its existing Range
edits from the end. Page's Replace and Replace All await this API before scheduling
save or refreshing matches. Both buttons are disabled while pending, and completion
checks window/surface/panel ownership. Rejection reports an error, refreshes current
matches and restores the controls without claiming a successful save.

The production Page journey used the pinned browser driver: three `cat` matches,
first bold, become `elephant` with exact persisted bytes
`<p><b>elephant</b> elephant elephant</p>`. A held receipt confirms one invocation,
disabled buttons and unchanged document while pending. Injected rejection leaves
content unchanged and reenables controls. Complete 1280×900 screenshots were read:
`/private/tmp/yore-find-pending.png`, `/private/tmp/yore-find-complete.png` and the
known-good Text revision `71e18e945` reference `/private/tmp/yore-find-reference.png`.
The Page titlebar, formatting toolbar, Find fields/buttons, editor text and status
bar match; desktop profile icon positions/time differ. An initial reference capture
at the wrong viewport was discarded and recaptured at matching dimensions.

The shared mounted replacement probe now calls the awaited surface API and passes
eight checks, including the returned receipt. All four repository gates pass:
7,176 tests passed, 45 conditional skips, zero failures. This migrates the production
panel's async contract; the default production editor remains browser-owned pending
remaining shared command/event and highlight realization.

### Find highlights without document mutation

Shared find highlighting now uses browser Highlight ranges, with per-surface names
and a lifetime-owned stylesheet outside the editing document. It does not insert
wrapper spans, split text nodes or normalize the admitted tree. Active matches use
the existing theme colors. Selection-only presentations rebuild their ranges; a
changed offset-text stream invalidates the search paint. Clear/dispose remove the
registry entries and stylesheet. Missing browser Highlight support rejects explicitly.
The legacy browser-owned editor keeps its existing span paint until cutover.

Nine browser checks pass: two registered paint layers, original text-node identity,
unchanged revision/source, shared selection on reveal, retained paint after selection,
invalidation after replacement, clear and disposal cleanup. Eight replacement,
nine toolbar and ten input/composition regressions pass. The complete screenshot
`/private/tmp/yore-rich-highlights.png` was inspected with actual inherited editor
theme colors: both matches are visible, the active match has stronger emphasis, and inline bold
formatting survives. A prior fixture capture mixed a hardcoded white background
with dark-theme text colors and was replaced. Native find paint is not implemented.

All four gates pass: 7,176 tests passed, 45 conditional skips, zero failures.

### Awaited link edits

The retained `setLink` API now returns an awaited source receipt. Shared mode applies
the existing revision-bound link transaction; browser mode preserves its existing
link realization. Page's link dialog awaits success before saving/updating status,
checks its lifetime again on completion, reports rejection, and refuses a saved
range if document source changed while the dialog was open. The redundant selection
restore was removed: the explicit link range already identifies the edit target.

Seven shared browser checks pass for create, retarget/text change, removal, exact
undo and read-only rejection. Production Page verifies a held edit leaves content
unchanged, successful completion persists the expected link bytes, and a concurrent
document replacement during the dialog is preserved rather than overwritten.
Complete 1280×900 screenshots `/private/tmp/yore-link-complete.png` and the known-good
`71e18e945` reference `/private/tmp/yore-link-reference.png` were inspected: titlebar,
formatting toolbar, linked text and status bar agree. An initial reference frame
captured modal closing animation and was replaced after confirming teardown.

Key/focus investigation found those production callbacks already use widget host
routing; no redundant surface-specific keyboard binding was added. All four gates
pass: 7,176 tests passed, 45 conditional skips, zero failures. Shared production
activation and native rich realization remain unfinished.

### Awaited context-menu plain-text paste

The retained `pasteText` method now returns a completion receipt. Shared mode uses
the existing revision-bound replacement transaction with paste-text newline semantics;
read-only and invalid ranges reject, and empty text leaves source unchanged. Page
captures document source when constructing its context menu, compares it after the
clipboard read, awaits insertion, and only then marks dirty/schedules save. A changed
document rejects the old menu range instead of applying late clipboard content.

Six shared browser checks pass for multiline insertion, source-exact undo, empty
paste, read-only rejection and unchanged content. Production Page was tested with
`bindClipboardHost` providers, never the OS clipboard: a held read was invoked once,
then a changed document survived its late result; a successful read inserted and
persisted exactly `<p>one<br>two</p>`. Providers were unbound afterward. The menu was
not listed by the interactive accessibility snapshot; DOM inspection showed its
actual geometry, and the inspected Paste item was activated with browser mouse input.
The successful case used an injected contextmenu event. This is browser seam evidence,
not physical HID or OS clipboard acceptance. The complete screenshot at
`/private/tmp/yore-menu-paste.png` was inspected for the two lines and Page chrome.

All four gates pass: 7,176 tests passed, 45 conditional skips, zero failures.
Production shared-editor activation, copy/cut realization and native rich support
remain unfinished.

### Ordered immediate clipboard intentions

The mounted rich editing port now exposes `copyInput` and `cutInput` for immediate
keyboard/menu intentions. Their selection capture runs after previously accepted
input and presentation, avoiding a stale request based on the last painted state.
Revision-bound `copySelection` and `cutSelection` remain available for delayed
positional actions. Both paths share ordered publication, exact writer failures,
read-only rechecks, and awaited retirement. Cut deletes only the captured revision
after successful publication; intervening typing rejects deletion. Controller tests
cover queued selection capture and typing during publication. Browser ClipboardItem
transport and production copy/cut routing remain outstanding.

### Browser rich clipboard transport

The shared receiver now handles copy/cut events and retained copy/cut commands.
It begins a deferred `ClipboardItem` write during the gesture, then supplies both
HTML and rendered plain text from the worker-captured fragment. A temporary host
projection resolves theme colors and table/block text; it is removed before the
publication wait. Document source remains untouched. Unsupported deferred clipboard
APIs reject explicitly. The owner admits cut deletion only after the write succeeds.
The `clipboard` mounted browser probe checks event cancellation, rich/plain bytes,
unchanged copy source, cut, exact undo, and writer failure identity without touching
the OS clipboard. This is synthetic transport evidence, not physical OS acceptance.
Production default shared-owner attachment remains outstanding.

### Awaited Page remote admission

Page remote writes now await `receiveHtml`, distinct from explicit file loading.
Shared reception preserves original source/history for equivalent canonical HTML
and rejects a captured revision superseded by queued local input. Read-only peers
may receive remote documents. The Page Yjs binding queues remote receipts, suppresses
local publication during reception, retains admission failures, and awaits accepted
remote operations during unobserve. Tests cover ordering, retirement and exact
failure identity; the browser `receive` probe covers equivalent bytes, presentation,
stale input rejection and read-only reception. This remains whole-document sync,
not the requested eventual fine-grained collaboration implementation.

### Shared history presented to Page

Worker snapshots now carry stable step IDs and named undo/redo entries (redo in
next-action order). Page selects a history adapter after loading: shared owners
use the worker stack and awaited history actions, while the legacy browser owner
continues using its existing snapshot history until cutover. Shared history actions
notify save hooks only after presentation succeeds. Controller tests prove identity
across undo/redo and branch replacement; the `history` browser probe exercises Page's
adapter against the worker, exact-source undo, timeline jumps and notifications.
The default browser Page undo/redo journey also matches the known-good Text revision.
Production shared-owner attachment and embed editing remain outstanding.

### Formatting persistence notifications

Shared retained formatting, color and text insertion now notify application input
subscribers after accepted worker presentation. Rejected operations do not notify;
subscriber failures remain part of the receiver's awaited work. Page refreshes its
toolbar state from acknowledged input as well as selection changes. The mounted
`toolbar` probe checks notification order, presented source at callback time,
undo/redo and read-only rejection. This closes the formatting save-notification gap
without changing browser-owned formatting or enabling the production cutover.

### Shared inline object insertion

`insertInline` now returns an awaited receipt. Its shared command sanitizes before
adding the existing zero-width caret boundaries and commits a single undo step;
sanitation to an empty fragment preserves the original selection and source.
Page waits for FancyText/Clipart insertion before dirty/save/status updates and
rejects a picker range when the document source changed during the dialog. Session
and browser probes cover sanitized SVG, continuation after the object, exact undo,
read-only rejection and empty insertion. Real Page FancyText acceptance via Enter
was checked with a held insertion callback and persisted bytes. The picker tile
layout currently overflows the viewport on both this branch and the known-good
Text revision; its hidden OK button remains an acceptance gap, not a passed UI
journey. Embed replacement/removal/layout and production ownership cutover remain.

### Revision-bound object deletion

Object removal now returns a receipt and uses the shared replacement transaction.
The host resolves only a still-mounted object ID to its current document span;
worker revision validation rejects any intervening input. Old IDs cannot target
newly projected objects after undo. Page's deletion handler awaits admission before
marking dirty, saving, updating status and dismissing the float popover. The mounted
`remove-object` probe verifies exact undo, one transaction, reminted IDs and stale
revision rejection. Its host now uses the production FancyText/Clipart embed rules;
inline insertion was rechecked under those rules too.

The real Page Backspace handler was reached with explicit editor focus, and its
successful deletion persisted. The probe also found legacy selection chrome leaking
`class="selected"` into browser-owned HTML reads; exact raw-byte comparison while
an object is selected is therefore not a valid passing assertion yet. This remains
a browser ownership cleanup requirement. Shared source reads use worker snapshots
and the shared removal/undo probe preserves exact original source.

### Browser selection chrome excluded from document reads

The legacy embed selection leak is fixed for save/share HTML, standalone HTML and
structured export reads. The surface remembers the authored class attribute before
painting selection; semantic clones restore that exact value, and deselection
restores the live attribute. Authored `selected` classes and whitespace are preserved
rather than globally stripping a class name. The browser repro
`rich-text-selection-chrome.mjs` checks four authored class forms across reads,
exports, switching selection and deselection (20 assertions). Shared source reads
remain worker-owned. Browser-native clipboard behavior is a separate path; the
staged shared clipboard already serializes the captured worker fragment.

### Shared object replacement

Replacement now validates an exact recognized object span in the worker, sanitizes
the first replacement element and requires that it is still an admitted object.
Empty sanitized content is ignored without erasing the object or redo history.
The immutable tree transaction replaces only that child, retains surrounding
structure and creates one undo step. The host returns the newly presented object
ID only after its revision is installed; old IDs reject. Page awaits the receipt,
guards picker source changes, selects the replacement and then saves. Controller
and mounted browser probes cover sanitization, exact undo, invalid spans/content,
new identities, empty replacement and read-only rejection. The real Page dialog
was checked with synthetic double-click ingress (CLI SVG locator unavailable),
Enter acceptance and a held replacement receipt; selection and persisted bytes
were confirmed after release. Physical pointer/IME acceptance remains separate.

### Shared object wrap/layout

Object layout now uses an exact-span worker transaction and an awaited retained
command. Persisted float/margin declarations are updated through the existing CSS
syntax boundary; unrelated styles survive, and inline mode removes only the wrap
properties. Repeating a setting does not add history. After projection, the host
returns and selects the current object ID. Page's popover waits for that receipt
before changing its selected button, geometry and save state, with one outstanding
operation at a time. Controller and browser probes cover all three modes, exact
undo, unrelated declarations, stale IDs and read-only admission. The real Float
left control was checked with a held receipt; Page remained unchanged while held
and persisted the completed result. Native wrapping/layout is still outstanding.

### Production DOM ownership integration

The DOM renderer now attaches the existing retained rich editing owner and input
receiver for production RichTextEditor instances. Peer Page startup awaits its
initial checkpoint before reading shared history. A real window startup exposed
an empty browser selection during initial presentation: caret construction now
uses the worker's projected focus boundary directly, independently of the global
selection service's current endpoints.

`docs/repros/page-shared-production.mjs` drives production Page with CLI keyboard
input. Its nine checks cover typing, persisted bytes, exact-source undo, redo,
awaited app quit, a fresh editor owner, reopened content, reset history and stable
document identity. Window close alone can retain the cached editor, so the probe
explicitly quits and relaunches Page to verify fresh ownership. Full screenshots
were inspected against the known-good Text branch. This is browser automation,
not physical HID/IME acceptance. Native rich rendering, broader production editing
journeys and user-visible input failure reporting still need completion.

The comparison caught the editable surface receiving the read-only background:
the recipe had equated `contenteditable="false"` with application read-only state.
It now uses the explicit `aria-readonly` state and retains the text cursor for an
editable shared owner. The nine-check journey was repeated after that correction,
and the corrected full screenshot matches the reference content and chrome.

### Visible host input failures

RichTextEditor now exposes a typed `onError` event carrying the original rejection
value. The DOM host reports failed startup/input through that event, and Page
shows an operation failure notification while retaining its existing dirty/save
semantics. The widget test checks error object identity. The production repro's
`rejectInput` sends a synthetic unsupported `beforeinput` intention; the event is
prevented, Page displays its notification, and source/history stay unchanged.
This tests the actual host-to-app reporting path, not OS IME failure acceptance.

### Native rich paragraph source geometry

`RichTextWhitespace` maps authored UTF-16 offsets to a paragraph's collapsed
ASCII whitespace, retaining explicit affinity at hidden boundaries. NBSP, other
Unicode spaces and surrogate code units stay intact. Preserved whitespace has an
identity mapping. The representation stores contiguous segments rather than an
entry for every code unit. Explicit BRs and block boundaries must be composed by
the native document layout, not passed off as ordinary whitespace.

`SkiaRichParagraph` shapes the projected text through the existing asynchronous
Skia service and translates carets, hits, selection ranges and style ranges back
to source offsets. Cancellation retires the acquired shape before returning the
original reason. Actual native FFI paragraph tests pass (9 tests/406 assertions,
including existing paragraph jobs), as do CanvasKit geometry comparisons and
pure Unicode/whitespace tests (23 tests/21,387 assertions). Default tests skip the
native suite when `YORE_SKIA_FFI_LIBRARY` is absent; the native run supplied the
verified local library. This is shaping/resource evidence, not GPU window or
physical input evidence. The primitive is not yet attached to native Page:
document block/style composition, mounted presentation and input remain required.

All four gates pass at this checkpoint (7,189 tests, 46 conditional skips). The
first full run had five timeout/watchdog failures during concurrent machine load;
after this worktree's other checks finished, the same full command passed without
changing budgets. The enabled native run separately covers the ordinarily skipped
paragraph suite, including cancellation after a shape has already completed.

### Native document paragraph composition

`SkiaRichDocument` composes resolved paragraph plans into detached document
geometry. Paragraph-local authored positions preserve adjacent empty blocks that
would otherwise collapse onto the same flat offset. Carets, nearest-block hits,
forward/backward selections and visible paragraph painting account for resolved
gaps and insets. Selection across an empty paragraph includes its trailing caret.
The owner validates placement before shaping, captures input plans, and retires
all earlier shapes if later preparation fails, retaining the original failure.

Actual native FFI tests cover empty-block hit/selection geometry and partial
preparation failure (10 paragraph job tests/413 assertions). CanvasKit comparisons
cover wrapped blocks, exact paragraph placement, backwards selection, empty
selection and stable retirement errors (21 tests/21,312 assertions). This remains
a geometry component: admitted-tree-to-plan conversion, styling, embeds, viewport
virtualization and the mounted native Page input/presentation path still need
integration. Native rich capability admission remains explicitly unsupported.

Validation also exposed timing sensitivity in the existing broad native async
geometry comparison: it exceeded its unchanged five-second timeout on two runs,
and Bun crashed during exit after one timeout. The new rich-layout tests passed
on both runs. Isolated verification then passed for the new tests (16 assertions)
and the existing geometry comparison (327 assertions, 3.3 seconds), followed by
the complete native file passing (10 tests/413 assertions). No timeout or native
admission budget was relaxed; the failed logs remain separate from passing runs.

The default full-suite run at this checkpoint failed seven existing timing checks
(syntax cancellation/navigation, speech synthesis, Wren highlight/boot and desktop
catalog launch). Its final result was 7,183 passed/47 conditional skips/7 failed.
The native rich-layout tests and the complete enabled native paragraph file pass;
the full repository gate remains a separate validation requirement.

A diagnostic `bun run test --parallel=1` retained every test and every timing
budget and finished with 7,188 passed/47 skips/2 failures. The remaining failures
were the existing Wren prelude and generated-binding worker boot budgets (206.3 ms
and 184.8 ms versus 100 ms). This is not a green replacement for the default run.
Lint, formatting and typecheck pass. No PR is ready on this evidence alone.

### Admitted paragraph source boundaries and explicit breaks

`RichParagraphSource` reuses the existing offset-map vocabulary for an admitted
paragraph subtree, without inventing block-closing newline bytes. It maps shaped
source positions back to absolute worker tree paths, preserves distinct empty
paragraph paths, recognizes injected atomic-object policy and rejects nested
blocks until document layout decomposes them. Comments and atomic interiors are
not caret locations. This is a source relation, not another document owner.

Explicit BR offsets now travel with paragraph plans. Browser measurements at a
20 px line height confirmed that `a<br>b` occupies two lines, while `<br>` and
`a<br>` occupy one; `a<br><br>` occupies two. Normal whitespace after a terminal
BR does not create another line, whereas preserved whitespace does. Native
projection retains those distinctions. A hit at the final painted caret resolves
before a placeholder BR, so typing does not unexpectedly create a new line.

Focused validation passes: 27 shared/CanvasKit tests (21,453 assertions) and three
selected native tests (24 assertions; eight unrelated native tests filtered out).
The native test follows admitted tree → source offsets → shaped document → hit
→ worker tree boundary, including an empty BR paragraph. These are controlled
geometry tests, not mounted Page, physical keyboard or IME acceptance. The prior
full-suite timing failures remain outstanding; no test budget was changed.

### Structural block flow and anonymous paragraph slices

Paragraph source maps can now cover a child slice of an admitted container. The
mapping wrapper is private: all returned paths and container offsets refer to the
original worker tree. Mixed content such as text + paragraph + text therefore
keeps distinct inline runs without reparenting document nodes or changing bytes.
`richBlockFlow` retains block ancestry, including table row groups that do not
add newlines to the shared offset model. It does not authorize flattening tables
or lists into ordinary paragraphs; native style/layout admission must handle their
actual semantics. An inline wrapper containing a nested block still rejects until
split-wrapper layout is implemented.

The native tree-to-hit probe now obtains its paragraph sources from this flow.
Focused checks pass: 30 shared/CanvasKit tests (21,497 assertions) and 3 selected
native tests (24 assertions; 8 filtered out). Tests cover mixed-content slices,
original container boundaries, unmodified trees, nested lists and table cell
paths, explicit breaks and empty paragraphs. Native Page admission remains off;
style resolution and the remaining specialized layouts are not implemented yet.

### Resolved font metrics

The native style path now has a CSS metric resolver using the existing parser and
font-shorthand expansion. It resolves point/physical units, percentages, em/rem,
absolute size keywords supplied by the host, and relative larger/smaller sizes.
Unitless line height remains an inherited multiplier; percentages and lengths
become inherited pixel values. Profile defaults and reverted-origin defaults are
separate inputs, so a heading's `revert` does not accidentally become `inherit`.
Deferred expressions, font-relative units requiring missing font metrics and
system-font shorthands reject explicitly. Native zero-size text remains unsupported.

`docs/repros/rich-text-metrics.mjs` compares actual browser computed styles with
the resolver (36 checks). Focused shared/CanvasKit tests pass (34 tests/21,527
assertions), as do four selected native tests (32 assertions; eight filtered out).
The native comparison shapes a resolved 12 pt font with 150% line height against
an independently specified 16 px/24 px reference. It does not verify named-family
selection: the role-only native font contract still needs an explicit document
font resolution path. The absolute-size ladder is host context for the selected
family, not a replacement for font discovery. Full-suite timing failures remain
outstanding, and native Page is still not admitted.

### Explicit native system families

The native provider now exposes optional `registerSystemFamily(family, alias)`.
Only providers created with OS-font opt-in may use it. A missing CoreText family
returns false without registering a substitute. Existing aliases cannot be
replaced. All family styles are prepared in a replacement registry before it is
published, and prepared asynchronous paragraph jobs retain their isolated font
registry. This does not change the toolkit's role vocabulary or admit Page yet;
document font-stack resolution and paragraph-style plumbing remain outstanding.

The binding was rebuilt from the verified Skia/SDL cache into
`/private/tmp/yore-native-rich-fonts/libyore-skia.dylib`. Two selected actual native
tests pass (29 assertions): missing/invalid families, strict-provider rejection,
alias collision, Times New Roman regular/bold/italic/bold-italic equivalence to
direct system-family shaping, and isolation of prepared jobs across admission.
These are native shaping/resource tests, not GPU-window or physical input evidence.

### Resolved stacks in paragraph layout

`NativeFontCollection.resolveSystemFamily` now owns and caches private aliases
for installed document families, including explicit null results for missing
families. Host-only paragraph typography and run formats accept resolved alias
stacks; toolkit `TypographyState` and font roles are unchanged. Stacks must be
nonempty and registered in the owning collection. Asynchronous layout captures
base and run stacks before queueing; document layout also captures each plan's
stacks before preparing its first paragraph.

An actual native mixed-family test shapes Times New Roman with an Arial bold run,
compares caret geometry after whitespace projection with an independently shaped
reference, and mutates the caller's arrays after submission to verify ownership.
It passes 13 assertions. Three collection tests pass 14 assertions, including
asset-only host rejection, missing aliases and disposal. Document CSS family-list
parsing, generic-family mapping and tree-to-style compilation remain outstanding;
this is the resolved layout input, not a completed native Page implementation.

### Authored font-family resolution

`rich-text-families.ts` parses ordered family lists with the existing CSS parser,
retains quoted literal names versus unquoted generics, and resolves font shorthand,
priority, inheritance and explicit origin defaults. Deferred variables/system
shorthands reject until their context is available. Host services supply installed
or bundled named families, generic mappings and the final fallback; missing named
families are returned separately from the resolved alias stack.

The browser probe `docs/repros/rich-text-families.mjs` passes 12 computed-style
comparisons. Its first run exposed a fixture assumption: Chromium on this Mac
computes `initial` to the named family `Times`, not the generic `serif`. The probe
now measures that initial host policy separately and supplies it to the resolver.
The native mixed-family test now resolves an authored missing-name/Times New
Roman/serif list before shaping (15 assertions pass). This does not yet provide
the native desktop's complete generic-family policy or mount native Page.

### Inherited element typography

`resolveRichElementTypography` composes font families, metrics and emphasis for
admitted HTML nodes. It accounts for semantic headings/emphasis/monospace tags,
legacy FONT face/size hints, and the word-processor profile's heading, pre and
blockquote rules. Parent, initial, profile and reverted-origin values remain
separate; deferred emphasis rejects. It does not yet compile block boxes, paint,
embedded objects or the full paragraph run plan.

`docs/repros/rich-text-typography.mjs` compares with the actual production Page
content stylesheet: 150 checks pass, including nested inheritance and explicit
revert/revert-layer behavior. An initial failure used a previously cached browser
module; reloading the isolated session loaded the updated resolver and passed.
Sixteen focused tests pass (86 assertions). An actual native heading test passes
nine assertions against independently specified 25.2 px/700-weight serif shaping,
including wrapping and caret geometry. No native Page acceptance is claimed.

### Typography over admitted source runs

`richTypographyFlow` now walks the structural block flow and computes inherited
font context for each block and inline run. Run spans use the existing paragraph
source relation; paths continue to address the original worker tree. Text,
explicit breaks and embeds remain distinct. Lists and table ancestry are retained,
and empty paragraphs retain their base typography. This is still an eager font
compiler, not complete block/paint admission or large-document virtualization.

Two focused flow tests pass (14 assertions), covering anonymous paragraphs,
nested sizes/weights/families, source paths, unmodified trees, embeds, breaks and
list/table ancestry. The actual native heading test now starts with admitted HTML
and shapes the compiled runs, including a SMALL child; it passes nine assertions
against an independently specified mixed-size paragraph. The first embed fixture
used a PNG data URL rejected by the existing Page import policy; it was corrected
to an admitted clipart path, without changing policy.

### Concrete document colors

`richCssColor` validates authored color grammar with the existing CSS parser and
resolves hex, legacy/modern RGB and HSL, alpha, clamping and escaped identifiers.
Named colors use Skia's existing named-color lookup through a bounded FFI output;
transparent and rebeccapurple are also explicit. The native `parseColorString`
no longer silently returns black for unsupported values. CurrentColor, variables,
relative colors and wider color spaces still require additional resolution and
reject explicitly; theme/inherited paint compilation remains outstanding.

The binding was rebuilt into `/private/tmp/yore-native-rich-colors`. A Chromium
probe passes 40 channel comparisons, and two shared tests pass 14 assertions.
The first native color test found byte rounding in the legacy Color helper;
parsed colors now use Color4f to retain fractional sRGB channels. GPU-window
acceptance and native Page paint are not established by these parser tests.

After that precision fix, the full native FFI test file passes: 8 tests and 209
assertions. Its one GPU-conditional test is skipped because `YORE_SKIA_GPU_TESTS`
was not enabled; no GPU-window evidence is claimed from this run.

### Inherited foreground and semantic color priority

`resolveRichForeground` resolves inherited color, Page link/blockquote defaults,
FONT hints and persisted semantic color attributes. Theme tokens stay semantic.
Initial foreground is explicit host context for the element's resolved color
scheme; custom-property scopes and deferred expressions still reject until the
full style compiler resolves them. Background boxes and decorations are separate.

The production DOM comparison passes 14 cases; ten focused color/editing tests
pass 49 assertions. Browser evidence changed two assumptions: `all:initial` can
reset color-scheme, and setProperty on a style attribute can retain an existing
color declaration's position relative to a later `all`. The resolver preserves
that position and removes its prior priority, matching Page's actual semantic
attribute realization (not a cssText-assignment approximation). Native document
paint is not yet wired to this resolver.

### Combined style flow and native paint evidence

The typography-only flow is now `richStyleFlow` in `rich-style-flow.ts`. Each
block and run carries one computed record containing typography and foreground.
The host supplies the foreground environment per element, including its resolved
color-scheme context. Initial semantic colors are captured and normalized; source
paths, anonymous paragraphs and atomic run identities remain unchanged.

Three flow tests pass (18 assertions), including quote, authored child color and
link inheritance. The native heading test now paints the compiled runs, including
a smaller translucent RGB word, and compares the complete offscreen pixel buffer
with an independently specified mixed-style reference. Its 12 assertions pass,
including nonempty paint, caret geometry and resource retirement. This is native
raster/paragraph evidence, not GPU-window, physical input or native Page acceptance.

### Inline line-height inputs and remaining backend gaps

Paragraph run formats now carry resolved line heights. Pixel lengths remain
fixed when a run changes size; numeric multipliers scale with that run. Queued
layouts and document plans copy length objects. Explicit normal restores natural
run metrics. Identical inherited multipliers retain the existing fixed strut path,
so merely compiling inherited values does not change heading geometry.

The browser probe `rich-inline-line-height.mjs` measures 80 px for an 80 px run,
160 px for a 4x run at 40 px, and a 24 px parent line box for a zero-height run.
CanvasKit and native positive-height tests match the first two and verify queued
ownership. **Zero inline height remains unsupported:** the actual native probe
returned 50 px instead of 24 px. It now rejects explicitly. Releasing the fixed
strut also exposed fractional native rounding (75.59375 became 76 in the heading
fixture); retaining it for unchanged inherited multipliers restores the existing
reference. Correct zero-height and fractional growing-line metrics remain backend
work, not solved by changing expectations or test tolerances.

### Isolated paragraph backend candidate (not vendored yet)

The source investigation found that `OneLineShaper` discarded the distinction
between no height override and an explicit zero before constructing a Run.
`Run::calculateMetrics` then treated zero as natural height. The existing CSS
patch also propagated its no-rounding policy only through forced struts, and
CSS struts rounded font metrics differently from inline runs.

An isolated copy of the verified native cache at
`/private/tmp/yore-rich-line-metrics-cache` now contains a candidate preserving
the override flag and applying the existing CSS strut metric policy to opted-in
runs. The original user cache remains unchanged. The candidate patch is saved as
`/private/tmp/yore-rich-line-metrics.patch`; it includes the existing base CSS
patch and has not replaced any vendored artifact or production manifest.

The direct diagnostic is reproducible with
`bun scripts/native/probe-rich-line-metrics.ts <explicit-dylib>`. The control
library returned heights 50, 80, 81, 160 for authored run heights 0, 80, 80.5, 160.
The candidate returns 24, 80, 80.5, 160, with zero retained resources. Its first
attempt still returned 24.45 for zero; aligning opted-in run metrics with the
CSS strut resolved that measured discrepancy. Native FFI/paragraph tests pass
24 tests/678 assertions, with one GPU-conditional skip.

Browser verification is pending. The isolated browser source is
`/private/tmp/yore-rich-line-metrics-wasm`, using the pinned Emscripten 4.0.7
container and existing CanvasKit flags. Its first build needed partition_alloc;
the exact DEPS revision `03cc513177b4340bee3dbfd46f6dd5fdded43b79` was fetched
read-only into that isolated tree. The browser rebuild is running. Shared zero
inline height still rejects until both backends and verified vendor outputs are
updated; the candidate is not a shipped fix.

A follow-up probe found an order dependency in mixed `normal`/explicit-height
runs: explicit 1x followed by normal measured 40 px, while reversing them measured
49.8 px. Chromium using the same bundled Monaspace face measures 50 px in both
orders. The isolated native candidate now includes height-override/half-leading
state in font-style grouping/cache identity and rounds natural run metrics under
the existing opted-in CSS policy. The diagnostic reports 50 px for both orders
of normal with 1x or zero, and still reports 24/80/80.5/160 for the single-run
cases. Native FFI/paragraph regression checks remain 24 pass/678 assertions,
with one GPU-conditional skip. `docs/repros/rich-inline-run-order.mjs` preserves
the corresponding seven-case browser measurement.

The in-flight browser build uses the earlier candidate snapshot. Once that
process completes, synchronize `Run.cpp`, `TextStyle.cpp` and `ParagraphCache.cpp`
from the isolated native source into the isolated browser tree and perform an
incremental rebuild before artifact verification. No shared cache or vendor pin
has been changed for either candidate revision.


The natural-parent probe exposed one more gap: without an explicit numeric
strut height, 80.5 px still became 81 px. The isolated source candidate now has
an explicit `cssMetrics` strut policy, included in cache identity, that applies
CSS font metrics and fractional line geometry to natural struts as well.
With the same bundled Monaspace font, the candidate reports 25/80/80.5/160 px
under `normal` and 24/80/80.5/160 px under `1.2`; mixed normal/explicit runs
report 50 px in both orders. The added native regression covers all 16 cases.
The candidate FFI/paragraph suite passes 25 tests and 695 assertions, with one
conditional Metal-window test skipped (GPU tests were not enabled). This is
actual native paragraph/raster evidence, not physical input or a Page window.
The native bridge and shared paragraph caller now carry the optional CSS-metrics
policy; zero inline height is admitted in the working tree. All 17 native
paragraph tests pass against the isolated candidate (486 assertions), including
heading typography and awaited jobs. Vendor pins remain unchanged pending the
final browser artifact build, so this integration is not ready to publish.


The incremental browser build initially reused stale object files because the
source copy preserved older timestamps. The artifact regression caught the
old order-dependent 40 px result; after recompiling the changed source files,
all 16 browser-WASM metric cases match Chromium and native. No vendor pin was
updated from the stale artifact. Reviewing the ellipsis constructor then found
a null-owner metric lookup introduced by the candidate; a separate native
process reproduced the crash. Ellipsis/hyphen shaping now carries the paragraph
owner and height-override identity, and ownerless runs retain default policy.
The corrected native paragraph suite passes 18 tests / 495 assertions, including
three truncation styles and resource retirement. The matching browser rebuild
is pending; these remain working-tree changes, not published completion.


The final CanvasKit artifact passes all 19 direct geometry/truncation cases.
Browser and native vendor manifests now pin the same 13-file source patch;
loader/WASM/declarations were regenerated rather than hand-edited. The repository
native dependency recipe validates all 21 archives in the isolated cache. The
shared CanvasKit paragraph suite passes 23 tests / 21,337 assertions. Standard
four-gate validation and production-FFI linking are running; native Page remains
unavailable until document layout and the mounted editing surface are complete.


The first standard suite run found two regressions (7,213 pass / 57 conditional
skips / 2 failures). Fixed explicit-height rows now retain their clamp when no
inline metric changes exist; a fresh Chromium probe confirms 28 px for all six
Latin, emoji, CJK and Arabic fallback samples. Placeholder geometry bypasses
font rounding, preserving the existing 20 px icon assertion. Three additional
native/WASM cases cover fractional boxes using a bound derived from float32
edge precision. The refreshed artifact passes 22 direct cases, and all 30 shared
paragraph/styled-text/fallback tests pass (21,360 assertions). The repository
recipe again verifies all 21 native archives. A fresh four-gate run is pending.


Final paragraph-fix verification: all four standard gates pass, with 7,215 tests
passed / 58 conditional skips / 0 failures / 153,849 assertions across 852 files.
The verified production FFI passes 29 selected native tests / 745 assertions;
one GPU-conditional test is skipped in that run. Enabling actual Metal windows
passes all seven native editor layout/navigation/retirement tests. The separate
Metal receipt test reports `presentedAt=0` despite completed submissions, both
with the new library and the known-good pre-patch library; presentation receipt
acceptance is unresolved, with no timeout/budget changes or success fallback.
Chromium's real CanvasKit loader passes all 22 metric/truncation/placeholder
cases. The production browser Page open/type/save/undo/redo/close/reopen probe
passes all nine checks. Complete screenshots at 1280×900 were inspected against
Text revision `71e18e945c09342252f0d6a482b5052b305edcdf`: toolbar rows, document
text, status bar and frame layout match after aligning the reopened window;
caret blink and clock time differ. Local captures are
`/private/tmp/yore-rich-metrics-page-before.png` and
`/private/tmp/yore-rich-metrics-page-after.png`. No image was uploaded. These are
automated browser/GPU checks, not physical HID/IME acceptance or native Page
completion.


### Explicit paragraph base direction

The private paragraph style and native ABI now carry resolved `ltr`/`rtl` base
direction. Native previously always used the default LTR base despite supporting
mixed-direction runs. Actual native/CanvasKit comparisons verify punctuation
ordering and caret positions in both bases (7 assertions). An awaited native
job retains RTL after caller mutation to LTR and rejects unresolved `auto`
without retaining a shape (6 assertions). The surrounding native suite passes
29 tests / 726 assertions with one conditional GPU skip, and shared
paragraph/styled/cache coverage passes 42 tests / 22,016 assertions.
`rich-paragraph-direction.mjs` compares the real Chromium inline box with the
shared CanvasKit caller: positions agree within Chromium's 1/64-pixel layout
grid after explicitly matching letter spacing (the desktop inherits 0.42 px).
This adds resolved paragraph direction, not automatic direction detection,
inline bidi isolation, or the still-unmounted native Page surface.


Computed style flow now retains paragraph direction/alignment on blocks and
inline runs, including legacy attributes and inherited logical start/end.
`richParagraphLayoutStyle` lowers resolved logical alignment to physical geometry
without accepting unresolved auto/match-parent context. Both LTR and RTL native
heading fixtures now start from admitted HTML and match independently specified
paragraphs' full pixel buffers and caret positions (24 assertions); style-flow
coverage passes 12 tests / 43 assertions. The first direction-wide suite run had
two unchanged 100 ms worker-boot failures (119.9 and 120.6 ms medians). After the
style-flow integration, all four standard gates pass with 7,217 tests / 61
conditional skips / 0 failures / 153,855 assertions across 852 files. No worker
budget, timeout or CI flag changed. Rich layout still needs automatic direction,
inline bidi isolation, block geometry and native surface mounting.


### Tree positions across native paragraph geometry

`RichDocumentSource` indexes the existing block flow and paragraph sources, keeping
original tree paths and distinct empty-block identities. Structural boundaries
choose adjacent paragraphs by affinity; comments and atomic-node interiors are
rejected instead of silently relocating the caret. `SkiaRichDocument` accepts
that index alongside its detached plans, verifies text and hard-break agreement
before shaping, and exposes tree caret/hit/selection geometry. It owns no editing
session, document mutation or history. Retirement still reuses the layout's
original failure object.

The shared source/CanvasKit suites pass 28 tests / 21,387 assertions. The new
native tree-geometry case also passes, including reverse selection, empty-block
hit-testing and disposal. The initial broader native run passed 21 tests but
hit the unchanged 5-second timeout in async/synchronous geometry comparison
(5,233 ms) while repository typechecking was active. That failure is retained;
no timeout or budget was changed. This is a geometry bridge, not a mounted native
Page surface or physical input acceptance.


The subsequent native paragraph run passes all 22 tests / 538 assertions with
unchanged limits. Lint, formatting and typechecking pass. The complete standard
suite reports 7,219 pass / 62 conditional skips / 3 failures / 153,904 assertions
across 853 files. All three failures are unchanged Wren timing checks: semantic
edit median 47.5 ms versus 42.2 ms cold, prelude worker boot 104.4 ms versus
100 ms, and all-module worker boot 120.9 ms versus 100 ms. Running those three
files alone passes 141 tests / 306 assertions; this does not turn the failed
full gate green. No budgets, timeouts, parallelism settings or CI flags changed.
Logs: `/private/tmp/yore-rich-tree-geometry-{shared,native,native-repeat,typecheck,lint,format,test,timing-isolated}.log`.


### Styled-tree paragraph compilation

`SkiaRichDocument.prepareTree` now lowers a computed rich flow through
`skiaRichParagraphPlan`, retaining its original tree source for caret/hit/range
queries. Base and inline font stacks, explicit slant, weight, size, line height,
foreground and paragraph direction reach the existing shaping contract. Missing
named families are reported on the layout while the host's explicit fallback
stack is retained. A block-placement callback sees full ancestry; there is no
implicit flattening policy for lists, tables or decorated blocks. Embeds and
differing inline directions reject before shape allocation pending their own
layout realization.

The two native LTR/RTL heading fixtures now exercise this full tree entry point,
including smaller Arial oblique runs within Times headings. Whole pixel buffers
and original-tree caret geometry match independently specified native paragraphs
(26 assertions). The document extent is at least the supplied viewport width;
an initial converted fixture incorrectly compared that extent with paragraph
ink width and was corrected after the pixel comparison had already passed.
Three compiler tests pass 10 assertions for hard breaks, missing families,
ancestry, preallocation rejection and exact placement-failure identity. These
are native shaping/raster and compiler checks, not mounted Page acceptance.


Compiler integration validation: lint, formatting and typechecking pass; the
complete native paragraph suite passes 22 tests / 540 assertions. The full
standard test gate reports 7,224 pass / 62 conditional skips / 1 failure /
153,915 assertions across 854 files (53.12 s). The failure is the unchanged
Wren semantic-token timing comparison: edit median 28.9475 ms versus cold
28.3304 ms. The two worker-boot checks that failed in the preceding integration
pass in this run. No budgets or timing flags changed, and the failed full gate
remains explicit. Logs are `/private/tmp/yore-rich-tree-plan-{shared,native,native-suite,lint,format,typecheck,test}.log`.


### Shared language-service timing investigation

The repeated Wren semantic timing failure was investigated with persistent
`yore.wren.langDebug` phase logs (analysis, declaration world, index declarations,
resolution and completion), followed by a Bun CPU profile. The suspected
`declaredAt` scan was not called by the long-module fixture, so it was not changed.
The profile instead identified per-identifier local filtering/sorting and the
whole-program member flattening inside return-type inference.

Local lookup now uses an analysis-owned name/scope index, retaining source-order
ties and the same declaration-before-use rule. Member inference uses the existing
bounded class/member lookup. It does not reuse stale semantic tokens after an
edit. Differential checks across every source position cover module locals,
nested shadowing, loop/block/method parameters and unfinished scopes (1,074
assertions); the existing language suite passes 101 tests / 426 assertions.
Three alternating runs against the unchanged Text worktree (matching source
blob IDs) report semantic edit medians of 28.4/42.6/36.8 ms before and
23.1/27.2/31.0 ms after. Inlay timings are mixed and are not claimed improved.
The post-change CPU profile no longer lists member-array flattening as a hot
operation. Profiling and diagnostic logs are in `/private/tmp/yore-wren-*`.


All four standard gates pass after these resolver changes: 7,227 tests passed,
62 conditional skips, zero failures and 154,989 assertions across 855 files
(38.58 s). The user-requested full rerun used the standard `bun run test` command
with unchanged timing assertions and parallelism. Previous failed runs remain
recorded above. Gate logs: `/private/tmp/yore-wren-resolution-{lint,format,typecheck,full-test}.log`.


### Integration after the code editor merge

Text PR #1400 merged as `cc061cf6d8912bfac21c904c29c33010026b51b2`.
The rich stack is preserved at `backup/native-rich-text-before-main-20261006`
and reconciled with main `cf822fb75fa7020e1b0b6d14a5cc27792bda3380`.
Current Menu, protected widget state, Wren APIs, font rendering and document
teardown remain intact. Page retains awaited transactions and its captured
clipboard revision. The shared Wren local index is present once; newer main
return-type inference takes precedence over the old rich branch optimization.

The intentional rich CSS line-height patch and main CanvasKit memory patch
were combined in the existing isolated source checkout and rebuilt with the
pinned Emscripten image. The recorded recipe and artifact hashes now describe
both patches. Native Skia was rebuilt from the isolated rich cache with the
current bridge. No unrelated user cache or platform/vendor CSS/DOM source was
modified. CPU CanvasKit renders 815 painted pixels in the smoke fixture;
24 actual native paragraph tests pass with 571 assertions. These remain
shaping/geometry tests, not native Page or physical HID/IME acceptance.

The new awaited toolkit APIs are exposed through generated Wren bindings.
Failure notifications provide `RichTextFailure.message` and `raise()`, which
throws the exact original rejection, including non-Error values. Promise
rejections themselves remain unchanged. Named history records cross both
language APIs. Page's ledger explicitly reviews its error and notification
service dependencies against the current frozen baseline.

Focused shared tests pass 272 tests / 1,973 assertions; paragraph and widget
integration passes 40 tests / 21,436 assertions. Lint, formatting and typechecking
pass. The first full run reports 10,057 pass / 63 conditional skips / 3 failures:
two unchanged 100 ms Wren worker-boot checks and a sandboxed local-server bind
failure in native audio cancellation. That run is retained; a host-permitted
rerun follows with unchanged budgets. Mounted native rich-text capability is
still not admitted.


The host-permitted full rerun reports 10,058 pass / 63 conditional skips /
2 timing failures / 211,744 assertions (70.51 s). Audio's local-server test
passes with socket access. The remaining failures are the unchanged semantic
edit comparison and all-module worker-boot budget; the prelude boot passes
this time. Logs: `/private/tmp/yore-rich-main-{full-test,full-test-host,typecheck-4,native-tests,geometry-tests,shared-tests}.log`.


### Native presentation lifetime and browser navigation regression

`SkiaRichPresentation` owns detached native shapes for the existing shared
controller's prepare/commit/abort protocol. Geometry is published with its
worker revision, an old presentation's abort cannot clear its replacement,
and late shape completion is retired before disposal resolves. Reentrant
shaping/release observes the same disposal promise. Preparation rejection and
shape-release failures retain their separate identities. Five lifecycle tests
pass 27 assertions; the real native tree-geometry fixture now uses this owner
and passes 19 assertions. This is preparation for mounting, not native Page
capability admission.

Browser production verification exposed missing vertical navigation and an
inert-shadow selection issue: the scoped Selection had no endpoints while the
shared projection was noneditable. Navigation now uses shared platform intent
mapping and a synchronous, selection-only DOM geometry operation; the adapter
restores noneditability and the input receiver before returning. It issues no
browser editing command. Selected text and selection painting read the owned
presentation range, rather than the hidden receiver's Selection. CSS highlights
remain outside persisted content. Pointer clicks/drags use hit-tested tree
positions and retain the initiating revision; document replacement mid-gesture
rejects instead of retargeting.

The pinned browser driver confirmed typing/save/exact undo/redo/awaited close/
reopen and stable file identity. Complete before/after screenshots against
main `cf822fb75` were inspected (`/private/tmp/yore-rich-integration-{before,after}.png`).
Headings, lists, quotes, links, inline marks, Unicode and code blocks match.
Keyboard extension, a measured third-paragraph click and a cross-paragraph drag
preserve document bytes and leave history empty. The highlighted selection is
captured in `/private/tmp/yore-rich-navigation-selection.png`. The existing
Unicode/bidi navigation comparison reports every case matching the browser;
normal, scaled and rotated caret geometry also matches, with exact stale-drag
failure identity. `docs/repros/page-navigation.mjs` reproduces the production
checks. These are browser-driver and synthetic fixture evidence, not physical
HID/IME acceptance. Native surface mounting, block/embedded-object realization
and native Page document journeys remain outstanding.

Both timing files that failed the integration full run pass in isolation on
exact main (594 tests) and the integrated rich branch (598 tests). This does
not turn the failed complete test gate green.


Selection/presentation integration gates: lint, format:check and typecheck pass.
The focused shared suite passes 255 tests / 1,906 assertions. The standard full
host-permitted suite reports 10,067 pass / 63 conditional skips / 2 failures /
211,787 assertions across 937 files (78.39 s). Both failures are the unchanged
100 ms Wren worker-boot budgets; the semantic edit comparison passes this run.
No budgets, timeouts or CI flags changed. Logs are
`/private/tmp/yore-rich-selection-{lint,format-check,typecheck,focused,full-test}.log`.
The new `page-navigation.mjs` fixture verifies receiver focus and noneditable
projection restoration in addition to unchanged document/history.

### Native visual rows and shared-worker geometry integration

`SkiaRichDocument.treeVertical` now moves between actual shaped rows, including
soft wraps and structurally distinct empty paragraphs. The caller supplies and
retains its desired document x. The returned point includes caret affinity:
the same offset can mean the end of one wrapped row or the beginning of the
next. Paragraph source/display translation preserves collapsed authored
whitespace rather than editing the stored text to fit the layout.

Actual native tests traverse wrapped rows in both directions with a desired x
beyond each row's trailing edge, and traverse an empty nested paragraph without
losing its structural identity. A separate fixture connects the real Bun
`RichEditingController` worker to `SkiaRichPresentation`, navigates using native
geometry, types into an empty paragraph, checkpoints, restores exact original
HTML on undo, redoes, and awaits disposal with zero native resources. This is
synthetic command/geometry integration, not mounted Page or physical HID/IME
acceptance. The surface, full block/object layout, and real native file journeys
remain unfinished.

Named document fonts now have access to the existing `SkiaText` font provider.
The native raster comparison verifies base and inline bold resolved faces under
both inherited bitmap and mono roles, with identical painted pixels. It did
not reproduce the suspected faux-bold issue; no faux-bold behavior was changed.

The paragraph/font native suite passes 24 tests / 594 assertions; the real-worker
integration passes one test / 15 assertions. Native tests explicitly skip when
`YORE_SKIA_FFI_LIBRARY` is absent. Lint, format:check and typecheck pass. The full
repository gate before adding the final conditional integration fixture reports
10,068 pass / 65 conditional skips / one failure / 211,788 assertions (40.67 s).
The failure is the unchanged all-module Wren worker boot budget: 136.5 ms against
100 ms. No budgets were relaxed. Logs:
`/private/tmp/yore-rich-vertical-{lint,format,types,native,full-test}.log`.

### Native viewport adapter and ordered geometry refresh

`RichEditingHost.refreshPresentation()` now admits resize/theme geometry work
into the existing controller queue without sending a document command. It
preserves revision, source, selection and undo history. Following input waits
for preparation and commit; retirement cancels preparation and awaits late work.
An actual shape failure retains its rejection identity and stops subsequent
editing, following the controller's existing presentation-failure contract.

`SkiaRichSurface` binds that host to native painting, selection/caret geometry,
viewport clipping, scrolling and pointer selection. The document compiler is an
explicit dependency. Width changes await shared refresh; pointer observations
retain both the presentation and viewport generation, rejecting a resize/scroll
race instead of selecting a new location. The surface owns no editable buffer,
history or worker. The toolkit continues to own mounted lifetime and read-only
admission. It is not yet wired into SkiaTree or enabled in capability admission;
the full word-processor layout compiler and OS input routing remain required.

Native fixtures use real Skia raster surfaces and the toolkit's mounted rich
owner, with a recording renderer supplying the test attachment. They verify
selection pixels, clipping, scrolled hit positions, stale-pointer rejection,
read-only behavior, host retirement, exact undo and geometry-only resize.
Two native tests pass 38 assertions; 36 controller/mounted-owner tests pass 202
assertions. These are synthetic integration tests, not an SDL/Metal Page journey
or physical HID/IME evidence.

The browser production Page journey still passes all nine typing/save/exact
undo/redo/close/reopen/identity checks. Complete screenshots of the same document
against main `cf822fb75` were inspected after aligning window geometry:
`/private/tmp/yore-rich-surface-{main-browser,browser}.png`. The title, formatting
controls, document content and status/footer match; the browser caret is focused
and subject to blink timing. Lint, format:check and typecheck pass. The full suite
reports 10,071 pass / 67 conditional skips / one unchanged Wren all-module boot
budget failure / 211,805 assertions (52.80 s). No budgets were changed. Logs:
`/private/tmp/yore-rich-surface-full-test.log`,
`/private/tmp/yore-rich-surface-final-{lint,format,types}.log` and
`/private/tmp/yore-rich-refresh-tests.log`.

Native profile compilation must include the actual shared DOM base rules, not
only `WORD_PROCESSOR_CSS`. Browser measurements on the existing comparison
fixture show paragraph/list margins and padding are zero because
`dom/base-styles.ts` resets those tags. The rich root has 16px/20px padding and
14px Times New Roman with a 21px line box. H1 uses 25.2px text, 37.8px line height,
and 12.6px/7.56px vertical margins. Blockquote has 4px vertical/12px left padding,
a 3px left border, and 7px vertical margins. Pre has 8px/10px padding, a 1px
border, and 6.5px vertical margins.

H2 additionally inherits the older global `h2` rule: Cairo/sans-serif,
0.15em letter spacing, uppercase display, and foreground opacity 0.45 (0.95
in the dark media rule). The rich recipe changes its size/weight/margins but
does not reset these other properties. The current rich typography compiler
does not yet reproduce that entire context. Do not enable native profile
admission by assuming all headings inherit Times, nor rewrite document bytes
to emulate the uppercase display transform. These measurements are native
compiler requirements; no shared base stylesheet or vendored CSS was changed.

### First native document-profile compilation

`prepareSkiaRichProfile` now supplies the viewport adapter from the shared
admitted tree rather than test-authored paragraph plans. Its initial supported
subset is paragraphs/divisions, spans, breaks, bold/italic emphasis, font
elements and relative-size inline elements. It resolves named fonts in the
same `SkiaText` provider, foreground colors, inline sizes and line heights, and
the measured 16px/20px Page padding. Serif fallback is explicitly Times New
Roman; native monospace uses the bundled mono role, and sans-serif resolves
Arial. Missing named families remain observable on the layout. Unimplemented
tags, attributes and styles reject before paragraph allocation; headings,
lists, decorated blocks, links/decorations and embeds are not yet admitted.
This compiler does not enable the complete native rich-text capability.

The mounted native test now uses this compiler with Times New Roman, bold,
italic, a colored 20px span, resizing, selection and scrolling. Browser Page at
the same 200px content-host width reports paragraph tops 16/37/67 and heights
21/30/21. Native total content height is the corresponding 104px including
bottom padding. The real native raster capture is
`/private/tmp/yore-native-rich-profile.png` (also included as blog media).

The same browser probe showed `<p>first</p><p></p><p>last</p>` has heights
21/0/21. Native profile layout now collapses the empty block's flow height while
retaining its structural editing point. Visual-row navigation skips that
zero-height block; an explicit structural selection can still type into it.
Typing creates a real line and undo restores the exact original source and
74px total extent. Explicit BR lines remain distinct from collapsed empty
blocks. The native surface also applies returned wrap affinity to its caret
paint and candidate geometry after accepted vertical selection.

The browser's computed `word-break`, `overflow-wrap` and `white-space` are all
`normal`. Native editing paragraphs otherwise use emergency word breaking.
The profile now explicitly requests normal breaking and rejects widths below
min-content until normal overflow layout is implemented; it must not silently
split authored words. Plain/code editor wrapping is unchanged. A native test
covers the rejection, resource retirement, ordinary word wrapping and existing
editor emergency wrapping. Same-revision refresh also invalidates late vertical
navigation completion, tested through the mounted shared owner.

Native line-edge navigation now uses actual shaped rows, retaining upstream
affinity at a soft wrap. Paragraph and document edges retain structural points,
including empty paragraphs. The viewport admits those selections through the
same owner queue as vertical movement, preserving bytes and undo history.
Caret affinity installs atomically with its selection revision, before the next
queued navigation callback. A queued End/Down test verifies that a soft-wrap
edge does not accidentally skip a row.
Targeted native/profile/presentation tests pass 33 tests / 696 assertions.
Lint, format:check and typecheck pass. These are native raster, shared-worker
and mounted-owner tests; desktop SDL/Metal input and Page file journeys remain
outstanding. The prior full gate has 10073 passes, 67 conditional skips and one
failure: Wren all-module boot measured 165.1ms against 100ms. The untouched
cf822fb75 baseline also fails that same gate at 150.5ms (9735 passes, 46 skips).
This is baseline evidence, not a passing gate; no budget was changed. Logs are
`/private/tmp/yore-rich-profile-full-test.log` and
`/private/tmp/yore-rich-profile-main-full-test.log`.

Final checkpoint `e243cfd82`: lint, format and typecheck pass. The full gate
with localhost access has 10073 passes, 68 conditional skips and the same lone
Wren boot failure (225.5ms / 100ms), logged in
`/private/tmp/yore-rich-profile-final-full-test-localhost.log`. Its sandboxed
attempt additionally failed an audio fixture's ephemeral localhost bind; that
file passes all six tests with localhost access, as does that test in the full
rerun. Native geometry tests above explicitly supply the native library; their
skips in the default full gate are not native acceptance.

### Normal line breaking without emergency splits

The vendored SkParagraph patch adds `ParagraphStyle::allowEmergencyWrap`
(default true, upstream behavior). False keeps an oversized word whole until a
legal Unicode line break, as CSS `word-break: normal` / `overflow-wrap: normal`
does; the line overflows instead. CanvasKit exposes it as
`ParagraphStyle.allowEmergencyWrap`, and the native binding takes it as an
optional fifteenth paragraph-record value. `SkiaParagraphText` requests it for
`wordBreak: "normal"`, so the rich profile no longer rejects widths below
min-content; plain/code editor wrapping keeps emergency breaks.

A native test compares rows, every caret and the extent against CanvasKit for
cases measured in Chromium (Monaspace Krypton 20px, 100px width): an oversized
word between short ones, ordinary wrapping, a no-break space inside a word, a
hyphen break and a lone oversized word. CanvasKit and the native archives were
rebuilt from the reviewed patch (`vendor/canvaskit/build-source.sh`); the
manifests record the new patch and output hashes. Browser Page screenshots
before and after are byte-identical (the DOM path is unchanged).

### Faux bold and text shadows in the native binding

The native text-style record now carries `TextStyle.shadows` (count, then
color/offset/blur per shadow, built as CanvasKit's `TextShadow`). Before, the
binding dropped them, so faux bold — a one-pixel unblurred copy for roles with
no bold cut (`FAUX_BOLD_ROLES`) — never drew natively. The existing
"executes shared paragraph caller" raster test (weights 200/400/700 against
CanvasKit) failed for that reason with both the old and the rebuilt archives;
it now passes.

Drawing the shadows exposed a second bug the rich-font paint test caught: faux
bold was chosen from the inherited role (`ui`) even when authored document
families replaced it (Page's Times New Roman, which has a real bold cut).
`SkiaParagraphText` now applies faux bold only when the run's face comes from
its role, matching the DOM, where Page's `<b>` uses the face's own bold. The
native skia suite passes 37 tests (13 conditional skips).

### Normal wrapping for ordinary Skia text

The non-editing paragraph path (labels, measured text) used to throw
"Paragraph overflow below min-content requires explicit line-break lowering"
whenever CSS-normal text was narrower than its longest word. With
`allowEmergencyWrap` that lowering exists, so the rejection is gone: ordinary
text passes `allowEmergencyWrap: false` unless it asks for `break-word`, and a
word wider than the line overflows as in the DOM. Single-line ellipsis keeps
emergency breaking, because truncation cuts inside a word. A CanvasKit test
(runs without the native library) covers normal, unbreakable and break-word
widths, and the native wrap test compares measured line counts with CanvasKit.

Once the native binding drew the faux-bold shadow, a side-by-side with the
browser showed Skia bold in VT323 heavier than the DOM's: SkParagraph also
synthesized an emboldened face (its fake-missing-styles path) under the 1px
copy, where the DOM rule sets `font-synthesis-weight: none`. Faux-bold runs now
request the face's normal weight (the `wght` variation still carries the
weight, so a variable fallback face is unaffected). The styled-text test now
asserts the exact contract — bold ink equals the regular ink unioned with
itself shifted one pixel right — and fails on the previous emboldened output.

### Inherited letter spacing in the native profile

Measured in Page (`docs/repros/rich-block-margins.mjs`): every block, headings
included, computes `letter-spacing: 0.42px` — the window body's 0.03em at
14px, inherited as a length. The native profile now passes that length
(as a per-paragraph em factor of its own size), so line widths and wrapping
include it. Known gap: SkParagraph's `TextLine` shifts each line right by
half the letter spacing (a Flutter compatibility shift marked "must be
removed" upstream), so native carets and glyphs sit 0.21px right of
Chromium's. Removing it needs another reviewed SkParagraph patch flag and a
CanvasKit/native rebuild; the native viewport test pins the shift until then.
(Fixed in step 9: the shared patch drops the shift under the CSS policy.)

### Headings and collapsing block margins

The native profile now admits H1 and H3–H6. Page's computed values, measured
with `docs/repros/rich-block-margins.mjs` at a 200px content width:

| Block | Font | Margins | Colour |
|---|---|---|---|
| H1 | 700 25.2px / 37.8px | 12.6px 0 7.56px | inherited (light); `accent / 0.35` (dark, base sheet's global `h1` — since removed, see "Leaked global heading rules removed") |
| H3 | 700 16.8px / 25.2px | 8.4px 0 5.04px | inherited |
| H4–H6 | 700, UA sizes (14 / 11.62 / 9.38px) | 0 (base reset) | inherited |

`<p>a</p><h1>Head</h1><p>b</p><h1></h1><p>c</p><h3>Three</h3><h1>End</h1>`
puts the blocks at tops 16 / 49.59 / 94.94 / 128.53 / 128.53 / 157.92 / 195.70:
adjoining margins collapse to the largest, an empty heading's own margins
collapse through it, and a heading inside a division collapses through the
division. The compiler reproduces this with one running collapse over the
document order (admitted blocks have no border or padding, so every margin
between two line boxes adjoins; the root's padding keeps the first and last
margins inside). A native test matches every top and the total height within
0.1px of Chromium (its 1/64px layout grid), plus the nested and
whitespace-only cases. The dark-mode H1 tint reaches the painter as an adaptive
colour, so a scheme change repaints it.

H2 stays rejected: it also inherits the global `h2` rule (Cairo, uppercase,
0.15em spacing, 0.45 opacity). Blockquote and pre need border and background
painting the paragraph plan does not model yet, so they stay rejected too.

### Leaked global heading rules removed

Decision (Eric): the dark-mode H1 tint is a bug to fix, not a context to
reproduce. The desktop base sheet (`dom/base-styles.ts`) carried the old
homepage's heading styles as bare selectors: `h2 { Cairo 16px/500, 0.15em,
uppercase, fg / 0.45 }` with dark `h2 { fg / 0.95 }`, a dark-only
`h1 { accent / 0.35 }` left behind when the homepage footer `h1` was deleted,
and `#content h2` hover/divider rules. The base sheet is adopted into every
window root, so the bare rules reached Page's editor. A census
(`docs/repros/heading-census.mjs`) of every `<h1>`/`<h2>` in the document and
all shadow roots, with Help, Blog, Mail, Tasks and Page open, found only
Page's headings: the toolkit `Heading` widget is a `div` with a heading role,
`#content` now holds only windows (whose bodies are shadow roots), and web
content lives in its own documents. All of those rules are removed; the
unrelated `#content p` / `.subtitle` / `.links` homepage rules are left as
they were (they match nothing in a window body).

Page in Chromium after the change: H1 700 25.2px Times in the foreground in
both modes; H2 700 20.3px / 30.45px Times, margins 10.15px / 6.09px, no
transform or extra spacing. The native compiler dropped its adaptive H1 tint
and now admits H2 (`<p>a</p><h2>Two</h2><p>b</p><h1>One</h1><h2>Two</h2><p>z</p>`:
Chromium tops 16 / 47.14 / 83.66 / 117.25 / 165.19 / 201.70, native within
0.1px). Blockquote and pre remain rejected.

### Review follow-ups (PR #1482)

Measured with `docs/repros/page-review-threads.mjs` in Page (trusted keys via
raw CDP, both `navigator.platform` paths):

- **Undo shortcuts run once.** The toolkit keyboard router delivers a key in
  the window's capture phase (`ui-keyboard.ts` → `input-routing-scope.ts`), so
  Page's `onKeys` handles Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z and Ctrl+Y first and
  prevents the event; the input receiver returns on `defaultPrevented`. Every
  chord applied exactly one history step and one `historyAction`. When Page's
  history is disabled (a live share) it does not prevent, and the receiver's
  own undo is the only one. No change.
- **Context menus see the logical editable state.** A shared owner keeps the
  projection `contenteditable=false` while its hidden input is writable; the
  menu sample read that attribute, so Cut/Paste/Bold/Italic/Link were disabled
  in every writable Page. It now reads the editor's `editable` state.
- **A right-click outside the selection reports the moved caret.** The shared
  owner applies the move asynchronously, so the sample still carried the old
  range (Copy offered the previously selected text). The menu now reads the
  requested caret (`richContextMenuTarget`, `rich-context-target.ts`, unit
  tested); the select is queued before any menu command, so later commands act
  on it.

### Page on the Skia renderer: mounting (step 1)

The Skia renderer now realizes `RichTextEditor` itself. There is still one
Page app, one widget and one shared `RichEditingController`; nothing in
`apps/page` knows which renderer drew it.

- **Admission.** `skia-capability-admission.ts` admits a `rich-text-editor`
  whose profile is `word-processor` (one with no profile is still refused).
  Document content is admitted later, per presentation, by the native profile
  compiler, which throws before allocating shapes for anything it cannot draw.
- **The port.** `SkiaRichText` (`skia-rich-text.ts`) is one per mounted editor
  in `SkiaTree.richTexts`, created on first use because the shared owner
  needs the awaited UI environment. It attaches a `SkiaRichSurface` to the
  widget's owner through `inputs.attachRichEditing`, opens the widget's
  `richTextHtml`, follows the widget's content box (a width change re-lays out
  through the owner's queue), and is retired with the environment's awaited
  teardown when the node detaches or the tree stops. The painter draws it with
  the word-processor recipe's input-colour background (a faint accent wash over
  the window colour when read only), the selection at accent/0.3 and the caret
  while focused. A palette or colour-scheme change lays the same revision out
  again, because document colours are resolved when the layout is prepared
  (a mount test switches light to dark and fails without the refresh).
- **Commands** answer from the owner's confirmed snapshots, mirroring the DOM
  renderer's shared-owner bodies: read/checkpoint/load/receive HTML, history
  and undo/redo, offset text, length, selection read/write, `format`,
  `textColor`, format state, inline insertion, link read/write, replacement
  batches and plain-text paste. `format`, `textColor` and history actions
  report `rich-text-input` with the same input types the DOM reports (now one
  shared module, `rich-text-input-type.ts`), so Page marks the document edited
  and saves. Selection changes report `rich-text-selection` after each
  installed presentation. `focus` and the host rectangle are the renderer's.
- **Rendered and selected text without a DOM.** `rich-rendered-text.ts` gives
  `plainText()` (`innerText`: collapsed white space, BR as a line break, two
  breaks around a P and one around other blocks, the largest at each run) and
  `selectedText()` (a Range's `toString()`: text nodes only). Chromium on the
  same nine fixtures, including Page's own document, returned byte-identical
  strings; Page's status bar reads 23 words / 146 chars on both renderers'
  text for the journey document. (The browser Page window showed
  20 words / 140 chars for that document right after `openFile`, while its
  editor's `innerText` measured 23 / 146 — a stale browser status, not this
  read. Observed on this branch, whose DOM change is only the shared
  input-type table; not yet confirmed on main. Noted for follow-up.)
- **Refused by name.** These throw (or reject) `SkiaRichTextUnavailableError`
  naming the action: `checkpoint-nodes`, `read-nodes`, `read-document`
  (Markdown export, `getDocument`), `read-standalone-html` /
  `checkpoint-html` standalone (HTML export), `export-pdf`, find highlights
  (`set-highlights`, `reveal-highlight`; `clear-highlights` is a no-op, since
  none can have been set), every embed command, and `format` with
  `copy`/`cut` (clipboard is step 2). `set-html`, `set-document`,
  `read-standalone-html` and `replace-range` are refused exactly as the DOM
  renderer refuses them once the shared owner holds the document.
- **Visible refusal.** When the compiler refuses a presentation, the
  controller latches the failure as it already did; the port records it and
  paints, in the danger colour where the document would be, "This document
  can't be drawn by the Skia renderer yet." and the compiler's reason. Opening
  such a file: Page's existing contract (a failed load destroys its window and
  rejects) is unchanged, and the shared file opener now turns an app's
  rejected `openFile` into its "Can't open" notice, like its two existing
  refusals, instead of an unhandled rejection that reached the crash screen.
  That is generic: every app, both renderers. A cancelled install (`CANCELLED`)
  stays silent.

Evidence (pinned FFI library `/private/tmp/pc-webgl-v3-ffi/libyore-skia.dylib`,
Skia cache `/private/tmp/pc-skia-1470-cache`, macOS Metal, scale 2):

- `sdk/platform/native/skia/rich-text-editor-mount.test.ts`: 3 tests / 27
  assertions. A `RichTextEditor` mounted in a real `createSkiaDesktopEnvironment`
  loads, reads, selects, formats (`<i>Hello</i>`, `formatItalic`), undoes to
  the exact source, paints ink, and refuses the named actions; a blockquote
  document rejects `loadHtml` with the compiler's message, paints the refusal
  and keeps refusing; a light-to-dark switch lays the document out again in
  light ink.
- `scripts/native/page-gpu.test.ts` (`YORE_SKIA_GPU_TESTS=1`): in the SDL/Metal
  desktop, Page opens a document of headings, bold, italic, a font colour and
  an inline size; the editor holds focus with its caret drawn; an SDL mouse
  click on Page's own Bold button bolds a selected word, and Page saves the new
  bytes; opening a blockquote document through the file opener shows the
  "Can't open" notice, leaves no Page window behind and does not touch the
  file. Screenshots: `/tmp/claude/page-shots/page-{opened,formatted,refused}.png`,
  and the same document in browser Page: `/tmp/claude/page-shots/browser-page.png`.
- `rich-rendered-text.test.ts` (2 / 11), admission (4 / 39), the rich and
  native suites (149 tests / 1,318 assertions) and every `skia-*` renderer
  test (437 pass, 2 skips).

Not done in this step, stated plainly: keyboard, text input, IME and pointer
editing inside the document are not routed from SDL yet (step 2), so the
selection in the journey is set programmatically and only toolbar formatting
is a real input; no physical HID/IME acceptance has been attempted. Blocks
beyond P/DIV/H1–H6 and inline font formatting (lists, quotes, pre, links,
decorations, tables, embeds) are refused (step 3). Accessibility and the
0.21px half-letter-spacing shift remain (step 4). One native drawing quirk
seen in these screenshots predates this work and is left alone: Page's toolbar
Select controls draw their chevrons over their labels.

### Page on the Skia renderer: native editing input (step 2a)

The Skia renderer now routes the host's keys, text input, input-method
composition, pointer and wheel into the widget's shared rich owner, the same
owner the browser's receiver feeds. Nothing in `apps/page` changed.

- **Keys** reach `SkiaRichText.key` through the renderer's `keyDefault`, after
  the widget's own handlers (Page's Cmd/Ctrl+Z, which runs once: the GPU journey
  undoes exactly one step per press). Navigation is the shared
  `richEditorNavigation`; the editing keys (select all, undo/redo, Backspace,
  Delete, Enter, Shift+Enter) are now one shared table, `richEditorKeyCommand`
  in `rich-editor-key.ts`, used by the DOM receiver too, and the input events
  they report come from one shared `richInputSample`. A read-only document
  navigates, selects and copies; its editing keys and text are not handled and
  produce no error.
- **Text and IME.** The host's text input becomes `insert-text`; its preedit
  becomes the owner's provisional composition, and the text that ends a
  composition commits it once (SDL ends one with an empty TEXT_EDITING and then
  TEXT_INPUT). Losing focus cancels a composition. `editingTarget()` reports a
  focused rich editor, so the native pump marks key samples `inText`/
  `composing` and places the OS candidate window at the editor's caret, in
  window coordinates.
- **Navigation geometry.** `SkiaRichDocument.treeHorizontal` moves by grapheme
  or word in the paragraph's displayed text, or across to the neighbouring
  paragraph that has a line box, landing on its near edge. The step rule is
  `rich-text-words.ts`, measured against Chromium's macOS `selection.modify`:
  a word step goes to the far edge of the next run of non-space text, with
  punctuation a run of its own (`Hello, world foo-bar  baz.` → 5, 6, 12, 16,
  17, 20, 25, 26 rightward); collapsed empty paragraphs are skipped, ones with a
  line are entered. A run of vertical moves keeps its starting x inside the
  owner's queue, so queued presses share it. Line ends stop before trailing
  white space the line does not show, as the browser's do.
- **Pointer.** A press, drag and release paint a provisional selection and
  commit once, through `selectFromHost`, so a drag does not re-lay the
  document out per move; dragging past an edge scrolls. Two presses select a
  word and three a paragraph (`richWordSelection`/`richParagraphSelection`,
  shared), and Shift extends. Click counts come from the shared
  `EditorClicks`, in both renderers.
- **Browser fixes found on the way.** Browser Page had no double/triple-click
  selection under the shared owner (its pointer handler prevents the browser's
  default, and a `pointerdown`'s `detail` is always 0 in Chromium). It now uses
  the same units and click counting. A fast second press also failed with
  "stale base revision" in both renderers: the first click's selection had
  advanced the revision. A gesture now commits against the document it
  measured (selection-only changes in between are fine; an edit still rejects
  it with "Rich selection changed during pointer gesture").
- **Caret** blinks with `CaretBlink` while focused (held still under reduced
  motion and during composition). The wheel scrolls the document; the caret
  reported to the host stays inside the editor box.
- **Shared embed recognizer.** `rich-text-embeds.ts` (`isRichEmbed`) is now
  the worker's and every renderer's, so offset maps cannot disagree.
- `read-selected-embed` answers null and `select-embed` with null is a no-op:
  no presented document can hold an embed yet (Page asks on every Backspace).

Evidence (FFI library `/private/tmp/pc-webgl-v3-ffi/libyore-skia.dylib`,
macOS Metal):

- `scripts/native/page-editing-gpu.test.ts` (`YORE_SKIA_GPU_TESTS=1`): SDL
  events pushed into the real desktop with `SDL_PushEvent` — a mouse click,
  TEXT_INPUT typing, a TEXT_EDITING composition committed by TEXT_INPUT,
  Option+Shift+Left twice, Backspace, Enter, Up, Cmd+Left, Cmd+Shift+Right, a
  double click, a drag across paragraphs and Cmd+Z — then Page's saved file.
- `docs/repros/page-editing-browser.ts` drives the same journey in browser
  Page over raw CDP (`Input.insertText`, `Input.imeSetComposition`, click
  counts). Every step ends in the same document and selection on both
  renderers: `typed`, `composed`, `日本`, `typed日本`, the line-break HTML,
  `Last paragraph`, `quick`, `brown fox.Last`, and the undone HTML.
  Screenshots: `/tmp/claude/page-shots/{page,browser}-editing-{ime,typed,drag}.png`.
- `rich-text-editor-mount.test.ts`: 8 tests — typing, IME, word/char
  navigation, deletion, Enter, undo, double click (through the broker and
  `renderer.textInput`/`pointer`), read-only silence, wheel scrolling.
- `rich-text-words.test.ts` (Chromium-measured steps, graphemes, word and
  paragraph units, gesture extension) and `rich-editor-key.test.ts`.
- Rich, renderer and native suites: 804 pass, 0 fail (817 tests, 13 skips).

Still to do in step 2, stated plainly: rich clipboard (HTML both ways, and the
right-click Cut/Copy/Paste menu — plain-text copy, cut and paste work from the
keyboard now), find/replace highlighting, link open, Tab in lists and tables,
embed insert/select/resize/delete, and drag and drop of text and files. Those
are refused or absent today, not approximated. BiDi: Left and Right are
resolved by each paragraph's base direction, as Chromium does (measured: in a
right-to-left paragraph Left moves forward; a left-to-right paragraph moves
through a right-to-left run in logical order); Cmd+Left/Right reach the
logical line end the paragraph's direction puts there. Copy and cut with
nothing selected leave the clipboard alone, as the browser's do (review
follow-ups on #1489).
No physical keyboard, mouse or IME hardware was used.

### Page on the Skia renderer: clipboard, context menu and find (step 2b)

- **Clipboard.** Copy and cut write the selection's rendered text (as
  `innerText` reads it) and, where the host clipboard takes more than text,
  its HTML: the captured fragment serialized by the shared codec with each
  theme colour written as the colour it paints now (`rgba(…)` in `style`, the
  `data-yore-text-color` attribute dropped), as the browser's copy does. Paste
  asks Page's paste hook first, then pastes HTML (sanitized by the owner's
  policy) or, with Shift or no HTML, text. With nothing selected, copy and cut
  leave the clipboard alone. The native binding gained
  `ys_host_clipboard_read_html` / `ys_host_clipboard_write_rich` over SDL3's
  MIME clipboard (`text/plain;charset=utf-8`, `text/plain`, `text/html`); the
  editing host exposes them as `readClipboardHtml` / `writeClipboardRich`.
  Rebuilt library: `/private/tmp/claude/page-ffi/libyore-skia.dylib` (built by
  `scripts/native/build-skia-ffi.mjs` from `/private/tmp/pc-skia-1470-cache`
  with ANGLE); the launcher rebuilds it automatically from the changed sources.
- **The HTML codec moved down** from `sdk/gui/internal/rich-text/html.ts` to
  `sdk/platform/renderer/rich-text-html.ts`, so the renderer can serialize
  without importing the toolkit; the worker and its modules import it from
  there. The calculator import gate now trusts `vendor/html-parser/` (parse5)
  and `vendor/css-parser/` as pure string parsers. The port loads the codec
  lazily, on the first copy.
- **Context menu.** A secondary press, the menu key or Shift+F10 asks the
  application for its menu (`rich-text-context-menu`), moving the caret to the
  pressed place first when it was outside the selection (the shared
  `richContextMenuTarget`). Page's menu Cut/Copy (`format("cut"/"copy")`) use
  the same clipboard path.
- **Find.** `set-highlights` / `reveal-highlight` / `clear-highlights` paint
  the word processor's marks (accent 0.25, the current one 0.5), mapped once
  per presentation from offset space onto the tree; reveal selects the match,
  which scrolls it into view. Marks are dropped when the text they were found
  in changes, as in the browser. Replace goes through the owner's
  `replace-ranges`.
- **Native fonts.** The core native font collection had no `code` role, so any
  widget asking for `codeFont()` (Page's find bar) threw on the Skia renderer.
  `code` is now the same face as `mono`, as in the DOM renderer.
- **Found, not fixed yet:** Page's find bar draws differently on the Skia
  renderer — its search and replace fields show no field frame and the replace
  field's placeholder is missing (compare `page-find.png` with
  `browser-find.png`). A Skia `Input` realization gap, recorded for box 6/7.

Evidence:

- `scripts/native/page-clipboard-gpu.test.ts` (SDL events, real macOS
  pasteboard): Cmd+C puts `this bold` and `<b>this bold</b>` on the pasteboard;
  Cmd+V pastes `<i>pasted</i>` from HTML another application wrote, without its
  `<script>`; Cmd+Shift+V pastes text; a right click inside a selection opens
  Page's menu and its Copy writes the selection; Cmd+F and typing `fox` marks
  both matches and selects the first. Screenshots
  `/tmp/claude/page-shots/page-{context-menu,find}.png`; browser
  `browser-find.png` (`docs/repros/page-find-browser.ts`).
- `rich-text-editor-mount.test.ts`: 11 tests, adding rich copy (resolved
  colour), rich paste (script dropped), a context-menu press that moves the
  caret, find marks that paint and do not change the document, and replace.
- Rich, renderer, native, Page and font suites: 811 pass, 0 fail.

Moved out of step 2 into step 3, where they belong: Tab in lists and tables
(no list or table is drawn yet), opening links (no link is drawn yet), embed
insert/select/resize/delete (no embed is drawn yet). Drag and drop of text and
files: browser Page does not do it either under the shared owner (its
projection is inert and the receiver has no drop handler), so it is new work
for both renderers, scheduled after step 3.

## Blocks and inline marks on the Skia renderer (step 3a)

The native profile now draws everything Page's toolbar and codec make except
tables and embeds: nested bulleted and numbered lists, quotes, code, rules,
paragraph alignment, authored margins (indentation), underline,
strikethrough, sub/superscript, links and inline highlights.

- **Box layout.** `skia-rich-profile.ts` builds a box tree from the style
  flow before shaping (horizontal insets: margin, border, padding), shapes
  every paragraph, then places them with CSS margin collapsing
  (`SkiaRichDocument.prepare`'s `arrange`). A box with a border or padding
  stops margins collapsing through it; an empty block with no line box keeps
  its caret but no height. Box paint (`RichBoxPaint`: block backgrounds,
  borders, list markers) is drawn behind the selection (`drawBackground`) or
  with the text.
- **Measured recipe.** Quote: 0.5em margins, 4/0/4/12px padding, a 3px
  accent/0.4 left rule, italic in foreground/0.7. Code: Monaspace 13px/1.5,
  0.5em margins, 8/10px padding, a 1px accent/0.3 border on accent/0.06, no
  letter spacing, white space kept. Rule: 0.5em margins and Chromium's
  `1px inset gray`, painted #9a9a9a top/left and #eeeeee bottom/right in
  both colour schemes (measured). Lists keep the base sheet's zero padding,
  so nested lists are not indented — as in browser Page.
- **List markers** follow Chromium's `ListMarker`: disc, circle and square
  are shapes sized from the item font's rounded ascent (bullet
  `(a·⅔+1)/2`, `a·⅔+8` before the content); numbered markers are the text
  `"1. "` in the item's font, ending at the content edge, on the first line's
  baseline. Unordered lists nested in one list draw circles, in two or more
  squares; numbering honours `start`, `reversed` and `value`
  (`rich-list-numbering.ts`, moved down from the shared owner so both use it).
- **Run paint** (`rich-text-paint.ts`, part of the style flow): decorations
  propagate with the colour of the box that drew them (one colour per run;
  different underline and line-through colours are refused), an inline
  ancestor's `background-color` paints the runs' font boxes (ascent to
  descent, as the browser paints an inline background — SkParagraph's own
  background fills the line height, so the paragraph draws it), sub/sup
  shift the baseline by Chromium's `size/5+1` and `size/3+1` of the parent
  size, additive when nested, through a new native `TextStyle` baseline
  shift. CanvasKit's JavaScript TextStyle has no baseline shift, so a
  CanvasKit host refuses sub/superscript by name (`kit.textBaselineShift`).
  CSS named colours (`yellow`) resolve from one table in `rich-css-color.ts`.
- **Links** paint in the accent with an underline; a click that presses and
  releases over the same link emits the widget's link event (Page opens
  internal links) and still places the caret; the pointer cursor shows over
  a link's text.
- **Quote** in Page's paragraph-style list was broken in both renderers
  (`formatBlock` rejected `BLOCKQUOTE`). The shared owner now treats a
  BLOCKQUOTE of inline content as a paragraph style: Quote retags the
  paragraph and Paragraph retags it back; the style list shows Quote.
- **innerText** (`rich-rendered-text.ts`) now keeps PRE white space, matching
  Chromium's `innerText` of the fixture exactly.
- **Resize fix:** the native caret query no longer throws while a resized
  layout is being made (it crashed the desktop pump when Page's window was
  resized).

Evidence: `docs/repros/page-blocks-fixture.ts` is one document with every
block and mark; `docs/repros/page-blocks.mjs` (browser) and
`scripts/native/page-blocks-gpu.test.ts` (SDL/Metal desktop, light and dark,
link click, Enter in a list, Quote) render it at the same window geometry.
`rich-profile-blocks.test.ts` pins 17 caret probes to Chromium's: every one
within 0.5px, the 0.21px letter-spacing shift included — except the line
holding sub/superscript.

**Known gap (fixed in step 9, the shared patch):** SkParagraph adds a run's
baseline shift to its line metrics twice (`Run::calculateMetrics` adds it to
`fCorrectAscent/Descent`, and `Run::correctAscent()` adds it again), so a
line with sub/superscript is taller than Chromium's (here 36.5px against
26.95px) and moves what follows down 9.5px. The fix is a SkParagraph patch,
like the 0.21px letter-spacing shift; both need a native Skia rebuild (and a
CanvasKit one for the letter spacing). The geometry test pins the current
offset so it fails once the patch lands.

## Tables and Tab (step 3b)

- **Tables** follow Chromium's automatic table layout for Page's tables
  (no `colspan`/`rowspan`, no table width — those are still refused by
  name, as are tables nested in cells): `border-spacing: 2px`, cells with no
  padding or border (the base sheet's reset), header cells bold and centred,
  `vertical-align: middle`. Column widths come from each column's widest
  min-content and max-content cell: columns that fit at their widest get it,
  ones that cannot fit at their narrowest get that, otherwise each grows from
  its narrowest towards its widest in proportion to the room it could use.
  The profile measures in two passes: build the boxes with every cell as wide
  as the table could be, shape the cell paragraphs for their intrinsic
  widths, then build again with the columns. Each cell is its own block
  formatting context (its children's margins stay inside it); a cell's
  background fills its row's height.
- **Geometry:** a press reaches the paragraph whose cell holds it (each cell
  paragraph carries its cell's row band as its hit area), else the nearest
  paragraph beside it before above or below it; Up and Down move to the
  nearest line wholly below or above, and among cells side by side to the one
  under the desired x — so Down from a header cell goes to the cell beneath it
  (`SkiaRichDocument.#blockAt`, `#blockBeyond`). Left/Right keep document
  order (the next cell), as in the browser.
- **innerText** of tables follows the HTML standard's algorithm
  (`rich-rendered-text.ts`): a tab after every cell but the last in its row,
  a line break after every row but the last, required line-break counts
  around blocks. It matches Chromium's innerText of the tables fixture
  exactly.
- **Tab** was unhandled in both renderers. It is now the document's in a list
  item (Tab indents the item, Shift+Tab outdents it) and in a table cell
  (Tab selects the next cell's content, Shift+Tab the previous one's); past a
  table's last or first cell, and anywhere else, Tab still moves the focus on.
  The innermost of a list and a cell decides. The logic is renderer-neutral
  (`rich-tab-target.ts`); `RichTextEditor` asks its renderer (`tab` action)
  from its own key handler and consumes the key only when the document took
  it. Verified in browser Page (raw CDP Tab) and natively (SDL Tab).
- **Measured** (`docs/repros/page-blocks.mjs` `runTables`): every probe's
  vertical place matches Chromium's; across a column x drifts by up to 0.64px
  — the 0.21px line shift plus the 0.42px of letter spacing SkParagraph's
  intrinsic widths carry (measuring without the editor's terminator removes
  it but then SkParagraph cannot fit a word in a column of exactly its width,
  the same half-letter-spacing quirk; the Skia patch step fixes both).

## Embedded objects and floats (step 3c)

- **Art is SVG drawn by Skia.** FancyText is an `svg` element and Clipart an
  `img` of an SVG, so the native build now enables Skia's SVG module
  (`vendor/skia/native.gn`, `skia_enable_svg`). `sdk/platform/native/skia/svg.cc`
  parses a document once (`SkSVGDOM`, its text shaped with HarfBuzz from the
  paragraphs' font provider) and draws it into a laid-out box; it also reads a
  family's ascent, descent and x-height (`ys_font_metrics`).
- **What the module is given** (`rich-embed-art.ts`): FancyText's markup made
  into what SkSVG draws as Chromium does — `href` as `xlink:href`, each
  `font-family` list as the one face the host resolves first,
  `paint-order: stroke` as a stroked copy under a filled one, and the page's
  inherited letter spacing as per-character `dx`. Anything outside FancyText's
  vocabulary is refused by name. Clipart is a `data:image/svg+xml` URL or a
  bundled `img/clipart/*.svg` file; its box is the SVG's own size, or 300 wide
  at its viewBox ratio, capped at the word processor's 160 × 120 keeping the
  ratio. FancyText's markup is written by the renderer-neutral
  `sdk/lib/internal/fancy-text.ts` (#1532), so inserting one works natively;
  its display, alignment and margin come from the word processor's recipe
  (`svg.fancytext`), which the native placement follows.
- **Inline objects** take `margin: 0 2px` and `vertical-align: middle`: the
  box's middle sits on the baseline raised by half the x-height.
- **Floats** (Page's Float left / right, with `margin: 0 0 8px 12px` or
  mirrored) go against their side at the top of the line their anchor is on,
  beside floats already there; the lines from there on wrap around them
  (`SkiaRichParagraph` shapes one segment per run of lines with the same
  room), the page contains its floats, and white space collapses across a
  float's anchor as CSS skips out-of-flow boxes ("Text [float] after" shows
  one space; `rich-text-whitespace.ts` `outOfFlow`). Floats inside table cells
  are refused.
- **Selection and commands:** a click on an object selects it (a 2px dashed
  accent ring 2px outside, dashed 4 on 2 off like Chromium's), reports
  `rich-text-embed` (a double-click opens FancyText's editor) and its geometry,
  which Page's float bar follows. Backspace/Delete removes it; `select-embed`,
  `read-embed-rect`/`-layout`/`-attribute`, `replace-embed`, `remove-embed` and
  `set-embed-layout` are implemented. Geometry reports are held while a
  command that replaces an object runs, so the edit's own presentation does
  not report the selection gone (it did, and Page dismissed its bar). Browser
  Page has no object resize; its object layout is the three float choices.
- **Generic fixes found on the way:**
  - Yoga placed every box `Relative`, so every box was a containing block:
    Page's float bar (absolute in a static layer inside the editor's
    positioned host) landed against the wrong box. Boxes are now `Static`
    unless they say otherwise (a sticky box is positioned), as in CSS. The
    recipes whose DOM CSS carried `position: relative` (`scroll-region`,
    `icon-grid`, `select`) are positioned as
    layout state by the toolkit (`CONTAINING_RECIPES` in `widget.ts`), which
    both renderers read, and the recipe CSS no longer says so. A native sweep
    of 14 apps before/after showed no difference beyond clocks, carets and
    random data.
  - A Skia Button press always reported a click count of 1, so no toolkit
    Button could be double-clicked natively (the Clipart picker's tiles). It
    now counts presses like other widgets.
  - SVG images decode in `SkiaImages` (the picker's thumbnails), capped at
    4096 px; the Clipart manifest is fetched relative to its module.
- **Measured** (`docs/repros/page-blocks.mjs` `runObjects`/`objectBoxes` vs
  `page-blocks-gpu.test.ts`): inline FancyText at 52.28, 31 (160 × 90) in both;
  the float bar at 88.28, 125 (browser) and 88.49, 125 (native, the 0.21px
  shift); floated right at 540, 16 in both; the Clipart after it at 83.95, 16
  in both. The floats fixture's probes match Chromium within 0.21px.
- **The caret is the text's height.** Chromium draws a caret as tall as the
  text it sits in (15px at y 67.13 on the line with the 90px FancyText, 15px
  at 139 on the next). Natively it was the line box everywhere (SkParagraph's
  `Max` rect: 120px, and 21px on a plain line). The shaped paragraph's
  `caret(offset, association, text)` now narrows it to the `Tight` rect of
  the character it belongs to, or of its other neighbour when that one is
  an object; an object beside no text gives the object's box. Only the
  drawn and reported caret (`SkiaRichSurface.caret()`, the drop caret) asks
  for it: navigation and selection of empty paragraphs keep the line box.
  Native is 15.5px at 66.66 and 138.52 (fractional font metrics; Chromium
  rounds); `page-blocks-gpu.test.ts` checks both lines within 0.6px.

## Exports, counts and the document window (step 3d)

- **Node tree and styled blocks are renderer-neutral.** `rich-html-nodes.ts`
  builds `getNodes`'s plain data from the admitted tree (per-node HTML from
  the shared codec), and `rich-text-blocks-read.ts` reads styled blocks from
  those nodes. The DOM renderer's `read-document` now goes through the same
  reader. Its old CSSOM reader dropped colours (it never read
  `data-yore-text-color`, and `parseColor` knew no colour names), so a
  document's colours and highlights now survive `getDocument` in both.
  Native nodes carry the saved markup; the browser's carry its display
  projection's `style="color: …"` too, a difference nothing reads (Markdown
  uses only `href`/`alt`/`src` and SVG `outerHTML`).
- **Standalone HTML** (`rich-standalone-html.ts`): every
  `data-yore-text-color` is written as the colour it paints now, in CSS's
  computed form, and the attribute dropped, as the browser's export does.
- **PDF**: the laid-out document drawn at 2x on white, cut into letter
  pages with the browser export's geometry (`pdf-image-pages.ts`: 36pt
  margins, page-wide slices), each page a native JPEG (`ys_image_jpeg`, new
  in the binding) written by a small PDF writer; one page is drawn per task.
  The browser's PDF used to be wrong: html2canvas clones the whole
  document and flattens a shadow root's children into the light DOM, so the
  editor lost its shadow root's adopted sheets and picked up document rules
  (a stray `p { font-family: Cairo }`). `pdf-raster.ts` now gives each
  element of the drawn subtree its own computed style inline in the clone,
  walking the original and the clone side by side without touching the
  original. It also draws each loaded `<img>` into a canvas there, because
  html2canvas loaded Clipart pictures and drew nothing. Browser and native
  exports of `PAGE_EXPORT_FIXTURE` now match, apart from html2canvas's own
  list markers (`runExportPdf` in `docs/repros/page-blocks.mjs`).
- **Parity**: on `PAGE_EXPORT_FIXTURE`, Markdown, styled blocks and
  standalone HTML match browser Page byte for byte (light scheme;
  `docs/repros/page-exports.browser.json`, `runExports`).
- **Counts** (box 6): the browser counted a document before its window had
  rendered, where `innerText` is `textContent` and drops every block break —
  14 words for the 29-word blocks fixture. Both renderers now read a shared
  document's rendered text from its presented tree with the HTML standard's
  innerText algorithm (`rich-rendered-text.ts`), which now reads embedded art
  as Chromium does (an image adds nothing; each SVG `text` is a block). It
  equals Chromium's `innerText` on every fixture and all 30 FancyText styles.
- **Document window natively** (`page-document-gpu.test.ts`): autosave, a
  named version and Revert, the titlebar document menu, a rename the window
  follows, an edited draft's close prompt (Cancel keeps it, Delete closes it
  and tears its editor down). Native menus spelled `Ctrl+Z` on a Mac: the
  native desktop now sets the shortcut platform as the browser shell does.
- **Box 6, Skia form controls**: the Select recipe is realized natively
  (`SELECT_DEFAULTS`: its frame, the caret's right padding, hover and focus),
  and so are text fields and areas. #1666 (merged into 3d) made the recipe
  sheet project `INPUT_DEFAULTS`/`TEXT_AREA_DEFAULTS`/`SELECT_DEFAULTS`, which
  now outrank the layered base sheet (measured in Chromium: an `input`-recipe
  field computes 16px, 8px side padding, 26px tall); a bare field has no
  recipe rule, so the base sheet's `input[type=text]`/`textarea` rule frames
  it, which Skia reproduces with `BARE_FIELD_DEFAULTS`. The caret also exposed a layout
  bug: Skia resolved an absolute box's percentage offset against the content
  box; Yoga now resolves it, against the padding box as CSS does. A native
  text field now takes its inset from its padding (the editor's own 6/4px
  margin stays a code editor's), its type from its style, centres a one-line
  field's line as a browser does, and draws its placeholder in the form
  controls' placeholder colour (foreground 0.4).
- **Hugging rows and zero-basis items**: every native Select was an empty
  25px box. Its label is a `grow()` Text (`flex: 1 1 0`); a browser sizes a
  fit-content flex container from its items' content, Yoga from their bases.
  In a row that hugs its width (auto width, not growing in a row, not
  stretched in a column), a zero-basis growing item now gets its content as
  its basis (`scene-layout.ts`, `#hugsWidth`). A before/after sweep of 43
  native apps changed only the Selects and fields this fixes (Page, Wire,
  Screensaver, Groove's number fields) besides random data and carets.
- **The Find field's ×** was Chromium's own clear button on a bare
  `type="search"` field, so native had none. Page's Find field (and the
  Clipart picker's search) is now the toolkit `SearchField`, framed like the
  Replace field (`size`/`codeFont` on a SearchField now reach its text). Its
  × is a toolkit Button on both renderers; `page-clipboard-gpu.test.ts`
  clicks it and the count goes to 0/0. `Input.type("search")` is gone, so a
  browser-only × cannot come back. The field now shows SearchField's
  magnifier in both renderers. The toolbar Find button's "pressed state"
  has nothing to match: hovered, held down and released, both renderers
  paint it the same (browser 211,219,233; native 211,218,233), and neither
  holds it down while the panel is open.
- **Since #1651** apps register from installed files during boot, so a
  native journey awaits `desktop.ready` before `loadAppModule`, and Page's
  `https:` link click dispatches to Surf (whose engine surface Skia
  refuses); the blocks journey records Surf's `openUrl` instead.
- **Print was not available natively** in 3d; step 4 adds it (below).

## Native Print (step 4)

- **The seam.** `Widget.print()` sends the renderer's `print` command. The
  browser keeps `window.print` (DOM) or its canvas snapshot (`printWidget`,
  canvas mode). A host with a system print dialog binds
  `SkiaTarget.printDocument(pdf, options)`: the renderer hands it the PDF
  being made and returns a `print-task`; the host awaits the PDF, shows its
  panel and reports a failure of either with a notification (a cancelled
  panel is not one). The native desktop binds it in `scripts/native/desktop.ts`.
- **What prints.** The renderer finds the document the widget is or holds
  (one rich-text editor) and asks it for `export-pdf` with the print's page
  setup. A widget that is not a document is refused by name ("Native print
  of a widget that is not a document is not implemented"): Tasks' and
  Wrench's Print do not work natively yet.
- **As the browser prints it.** The document is laid out again at the page's
  printable width in CSS px (`pdfPrintableWidth`: 7in = 672px with normal
  margins), in the profile's printed type (`RichTextProfileLook.print`: 16px
  = 12pt, 1.5, no padding — the DOM print rule now reads the same value) and
  in ink on paper (`printPalette()`, the same values `printPaletteCss`
  writes; a colour the document chose prints as chosen). Margins are the
  print sheet's `@page` ones (0.75in, 0.4in, none) and orientation turns the
  letter page. Pages break between lines and objects, never through one
  (`SkiaRichDocument.unbreakable`, `pdfPageSlices`); the export keeps the
  browser export's plain cuts.
- **The macOS side** (`sdk/platform/native/skia/print.{h,mm}`,
  `ys_host_print_pdf`/`ys_host_print_status`): the PDF's pages go through a
  print view that draws each page 1:1 on the paper, offset by the printer's
  imageable area (PDFKit's own print operation scales and moves it), shown as
  a sheet on the desktop window. `printDestination` (a harness option) saves
  the job to a file with no panel; `scripts/native/page-print-gpu.test.ts`
  prints Page's fixture through the titlebar menu that way and checks three
  letter pages, as browser Page prints it, then a landscape, narrow-margin
  print through the renderer command (792×612; text at the 0.4in margin).
- **Compared** with browser Page's print (`docs/repros/page-print.mjs` then
  `docs/repros/print-to-pdf.ts`, which honours `@page`): same margins (54pt),
  same page count, same line breaks, same 12pt type. Browser Page used to
  print 0.933× small (672/720): the rich-text editor's OS input receiver
  layer (`rich-text-input.ts`) is absolutely placed with the viewport's
  on-screen pixel width, so inside the printed subtree it overflowed the
  page and Chrome shrank the whole print to fit. It now carries
  `PRINT_HIDDEN_CLASS`, which both print sheets hide. Print emulation hid
  it: the layer is re-measured on resize, so at an emulated 672px viewport
  it was 672px wide too, and an absolute box adds no min-content width.
- **Gaps:** the print view is laid out for the printer chosen when the panel
  opens; a later paper change in the panel keeps the first imageable area.
  The pages are 2x raster images (vector PDF needs Skia's PDF backend, which
  the native build leaves out: `skia_enable_pdf = false`).

## Text drag and drop (step 3e)

Browser Page had no text drag and drop: the shared owner's view is a passive
projection over a hidden input receiver, and the editor's pointerdown
prevents the browser's own drag. So this is new in both renderers, with one
set of rules.

- **The edit** (`sdk/gui/internal/rich-text/drag-move.ts`,
  `move-selection` in the editing contract): the selection's content is
  pasted at the drop offset as the document's own markup (marks, links and
  colours travel), then, for a move, the source is deleted. Inserting first
  keeps offsets before the source valid. One undo step, "Drop", with the
  dropped content selected. A move onto the selection itself changes
  nothing. The emptied mark a moved word leaves (`<b></b>`) is what Cut
  leaves today: the same delete path.
- **The gesture** (`sdk/platform/renderer/rich-text-drag.ts`): a plain single
  press over the painted selection of an editable document arms a drag;
  4px of travel starts it; the release drops at the caret position under the
  pointer; Option or Ctrl at the release copies; Escape ends the drag where
  it began. A press that never moves is a click (the caret goes there).
  Accepted drops report `insertFromDrop`.
- **Skia** paints a drop caret beside the selection (`setDropPoint`); **DOM**
  moves the receiver's caret to the drop point while dragging.
- **Verified** in both: `scripts/native/page-drag-gpu.test.ts` and the drag
  half of `docs/repros/page-editing-browser.ts` end in the same documents
  (move, undo, click without moving, Option copy, Escape).
- **Not done:** a release outside the text drops at the nearest caret
  position; text cannot be dragged out of the editor to another widget or
  app.
- **Files** (decided, Goal box 9): a generic drop contract on both
  renderers lets any window accept dragged VFS files (Filer → window,
  native included); Page turns a dropped image into an inline image object
  and any other file into a link. Not built yet.

## Foreign paste and merged cells (step 5)

- **One vocabulary.** `rich-page-vocabulary.ts` (`PAGE_VOCABULARY`) is the
  elements, attributes and style properties a Page document is made of. The
  Skia profile admits exactly it and refuses anything else by name, as
  before; the word-processor import policy carries it
  (`RichTextHtmlPolicy.vocabulary`).
- **Paste normalization** (`rich-paste-normalize.ts`, run by
  `pasteRichDocument` in the shared document, so for both renderers): after
  the import policy has removed scripts, handlers, unsafe links and foreign
  images, the paste keeps what Page can say and loses the rest. Classes, ids
  and data attributes go; style declarations outside the vocabulary go
  (margins only with lengths the layout resolves); a style written entirely
  in the vocabulary is kept byte for byte. Tags: the user agent's meaning in
  Page's words where one exists (`ins` → `u`, `del` → `s`, `code`/`kbd`/`samp`
  → a monospace span, `mark` → a yellow span, `dd` → an indented block,
  `center` → a centred block, `q` → its quotation marks, a span with
  `vertical-align: super|sub` → `sup`/`sub`); other block containers become
  `div`s; form controls, media, `col`/`colgroup` and ruby annotations are
  removed with their content; any other tag gives way to its content
  (`google-sheets-html-origin`, `abbr`, …). A table's caption becomes a
  paragraph before it. HTML already in the vocabulary is unchanged.
  `rich-paste-normalize.test.ts` holds Google Docs, Word, Google Sheets and a
  web page to the result, and every normalized paste to native admission.
- **Merged cells** natively (`skia-rich-profile.ts`): the HTML table model
  places each cell in the first free column of its row (`tableGrid`), a
  `colspan` cell widens its columns by what it needs beyond them in
  proportion to their widest content, and rows are sized in a second pass: a
  cell spanning rows that is taller than they are shares the extra among them
  in proportion to their heights, as Chromium does. Measured against browser
  Page (`runSpans` → `PAGE_SPANS_BROWSER`): every probe within 0.7px across
  (the letter-spacing drift) and exact down. Nested tables are still refused
  by name.
- **Verified in both renderers:** the same Sheets clipboard
  (`PAGE_PASTE_SHEETS`) through a real paste event in the browser
  (`runPaste`) and through the macOS pasteboard and Cmd+V natively
  (`scripts/native/page-paste-gpu.test.ts`) gives the same document, which
  native lays out. A pasted block (a table, a heading, a list) splits the
  paragraph at the caret, as a browser's paste does: the halves either side
  of it, an empty half dropped, inline text among pasted blocks made a
  paragraph of its own, the caret at the start of the second half
  (`replaceRichRange`'s `splitBlocks`, paste only; `session.test.ts`).
  Before, it landed inside the paragraph (`<p><table>…</table>Start</p>`).

## File drops (step 6)

- **The contract** was already there and renderer-neutral:
  `Widget.allowDrop()` + `dropFilter("files")` + `onDrop(e)`, with `e.paths`
  and `e.x`/`e.y` in the widget's box (`sdk/gui/internal/drag-drop.ts` →
  `fileDropTarget`), fed by Filer's and the desktop's file drags in both
  renderers. **Files from outside Yore** (the browser's OS drag, a Finder
  drop on the native desktop) now reach any such widget too: the desktop
  installs an importer (`sdk/gui/internal/external-file-host.ts`, installed
  by `shell/file-manager/external-drop.ts` `beginExternalDropImports`) that
  copies them into `/Home/Desktop` and the widget hears an ordinary Drop of
  their paths; with no desktop (a test) such drops are refused.
- **Where it lands:** `RichTextEditor.offsetAt(x, y)` (closed
  `read-offset-at`; DOM `offsetAtPoint` from the host rect, Skia
  `SkiaRichText.offsetAt` from the editor's `visualRect` in its tree's
  coordinates; in Wren too).
- **What it becomes** (`apps/page/page-model.ts` `dropMarkup`): a PNG,
  JPEG, GIF or WebP (by its bytes, not its name) up to 8 MB is a **picture**
  — `<img class="picture" src="data:…" alt="name">`, a new Page object
  (`richEmbedKind`), admitted by the policy only with a raster data URL
  (`RICH_PICTURE_SOURCE`), styled `max-width: 100%` in the DOM and laid out
  natively at its pixel size capped to the text column (`richPictureBox`),
  decoded once (`MakeImageFromEncoded`, deferred; refused past 50
  megapixels, read from the header). Any other file is a link,
  `<a href="file:///…">name</a>`; Filer claims `file:` and shows the file
  (see the change to the plan in the Goal). Objects sit between zero-width
  spaces as before; text and links inserted beside them no longer get them.
- **Verified in both renderers:** `scripts/native/page-file-drop-gpu.test.ts`
  drags a PNG and a text file from a native Filer window onto Page (SDL
  mouse events; the harness now reports held buttons on motion, as SDL
  does — a file drag reads a buttonless move as a release outside) and
  `docs/repros/page-file-drop-browser.ts` does the same through Chromium's
  own drag (CDP `Input.setInterceptDrags` + `dispatchDragEvent`); both end in
  `PAGE_DROP_RESULT` (`docs/repros/page-drop-fixture.ts`), and the link
  launches nothing.
- **Gaps:** a large photo is embedded whole (up to 8 MB; bigger is linked)
  and decoded on the page's thread when first drawn. A Filer window opened
  natively with a file selected used to throw in its preview ("Paragraph
  emergency word breaking is not implemented yet"); since #1688 Skia breaks
  long words, and the journey now opens one on a file with a 56-character
  name and checks its preview, laid out as Chromium lays it out. That
  journey found the file deselected in both renderers once the window
  settled: Filer's find effect runs as a window opens and reverted an
  already-unfiltered folder view (`setEntries(null)`), which cleared the
  selection. Reverting what is already shown is now a no-op.

## Collaboration over native WebRTC (step 7)

- **The library:** `libyore-rtc.dylib` — libdatachannel v0.24.6 with Mbed
  TLS 3.6.7 (DTLS; no OpenSSL, media or WebSocket), pinned in
  `vendor/libdatachannel/manifest.json` and built into an external cache by
  `scripts/native/build-rtc.mjs` (about 40 s; see
  `vendor/libdatachannel/SOURCE.md`). Nothing is patched.
- **The seam:** libdatachannel calls back from its own threads with strings
  that live only for the call, so `sdk/platform/native/rtc/yore-rtc.c`
  copies every callback into a mutex-guarded queue and JavaScript drains it
  on its own thread (a 5 ms poll while any connection is alive — the
  existing native pattern; no `threadsafe` JSCallback).
  `peer-connection.ts` is a browser-shaped `RTCPeerConnection` /
  `RTCDataChannel` (real `Event`s on an `EventTarget`, `on<event>`
  properties) over it: the data-channel subset Trystero and the network
  probe call — `setLocalDescription()` with no description, rollback,
  trickled candidates, `createOffer`, one ordered reliable channel,
  `bufferedAmount`/`bufferedamountlow`. Negotiation is never automatic
  (perfect negotiation drives it). The signaling state is the W3C state
  machine kept in JavaScript: libdatachannel changes its own inside the call
  but reports it later from its thread, and that late report could undo a
  newer state. Media, `getStats` and `restartIce` are absent, so callers take
  their fallbacks. `yore.rtc.debug` = "1" traces it (`[native-rtc]`).
- **Wiring:** `NetworkHost.peerConnection()` is the host's class (the
  browser's own; the native one, or null without the library).
  `sdk/platform/webrtc-probe.ts` is the one ICE probe both hosts run with it,
  and YoreNet (`fabric.ts` `withHostConfig`) hands it to Trystero as
  `rtcPolyfill` for every room, the relay probe's included. The desktop
  (`scripts/native/rtc-library.ts`) loads the library from
  `YORE_RTC_LIBRARY` or the build's default path and refuses a stale one by
  name; without it the probe reports `native-webrtc-unavailable`. Signalling
  needs nothing new: Bun's `WebSocket` reaches the Nostr relays.
- **A native focus bug it found:** a window whose tree kept its editor
  focused while another window (the share dialog) held the desktop's focus
  never got it back on a click — the Skia renderer reported focus to shared
  policy only when its tree's focus *changed*. `#setFocus` now reports the
  same widget again when the desktop's focus is elsewhere (and re-arms text
  input). Any second window over a native editor hit this.
- **Verified:** `sdk/platform/native/rtc/peer-connection.test.ts` (two
  native connections on loopback through the W3C calls, then Trystero's own
  `peer.mjs` on both ends) and `scripts/native/page-share-gpu.test.ts`, over
  the real YoreNet (public Nostr relays, STUN): a native Page hosts from its
  title menu, its copied link opens a browser Page as the peer, and edits go
  both ways; then a browser Page hosts and the native desktop joins through
  the browser's copied link, edits both ways. Both journeys pass in about 7
  and 15 s. `yore.yorelink.debug` = "1" now traces Page's binding
  (`[page-collab]`: pushes, drops, remote applies).
- **Observed, not fixed:** across 30 runs, two legs failed. One was native
  shutdown (Page's last save after the desktop's UI is gone — the box 6
  item). The other was the browser's own editor losing one keystroke typed
  by agent-browser ("Then he browser.") with no remote write traced in
  between. Page's binding also drops a local push made while a remote write
  is being applied (`share-binding.ts`, `if (pendingRemote)`), relying on the
  next keystroke to carry it — coarse whole-document sync as designed, but
  the last edit of a burst can wait for the next one.

## Native accessibility (step 8)

- **One tree, renderer-neutral:** `sdk/platform/renderer/accessible-tree.ts`
  derives what a screen reader is told about each widget — role (ARIA's
  vocabulary, closed), name, description, value, level, states (focused,
  disabled, checked, selected, expanded, pressed, read only, protected) —
  from its kind and `SemanticsState`, as the DOM renderer's elements and
  ARIA say it to a browser. Layout widgets are transparent; controls named
  by their content (buttons, links, checks, tabs, headings, text) are
  leaves; hidden and inert subtrees are absent; window controls are
  "Close"/"Minimize"/"Zoom"/"Collapse". `skiaAccessibleDesktop` builds it for
  every visible root, topmost first, with the desktop's focused widget
  marked (`skia-desktop-queries.ts`).
- **The macOS bridge:** `sdk/platform/native/skia/accessibility-tree.mm`
  keeps one `NSAccessibilityElement` per accessible widget, by identity
  across updates, as children of the SDL window's content view (a window
  is an AXGroup whose role description is "window"). The focused text
  field's element is the existing text peer's (`text-accessibility.mm`),
  placed where the field sits; before a tree is published it stays under
  the view, as before. The application's focused element is set with
  `accessibilityApplicationFocusedUIElement` (SDL's view cannot say which
  child has the focus). AXPress and AXFocused only enqueue intent (host
  events 20, 21); the renderer's `assistiveAction` reaches the same shared
  behavior a pointer or key would (a Button's assistive activation, a
  check's activation, a press event; focus for focusable kinds).
- **Cost:** the tree is recomputed at most every 100 ms and published only
  when it changed (`scripts/native/accessibility-tree.ts`). Frames are not
  in it: projecting every widget cost ~12 ms a poll (0.3 ms per widget),
  so an element asks for its frame when VoiceOver does
  (`ys_host_accessibility_frames` → `skiaAccessibleFrame`). With Page open
  a snapshot costs ~0.4 ms.
- **Rich text:** the text bridge now also speaks for Page's editor
  (`SkiaRichText.accessibility()`, `#richAccessibility` in the renderer):
  the value is the offset text (one line per block, without the last
  block's boundary), the selection is read and set, and AXSelectedText
  types through the same input path as the keyboard. Lines are blocks, not
  visual lines; range geometry and hit testing are not answered for rich
  text yet.
- **Verified:** `window-policy-skia.test.ts` (the derived tree of a real
  Skia desktop: window name, static text, button, checkbox, focused field,
  frames) and `scripts/native/accessibility-gpu.test.ts` on a running native
  desktop with Page: Page's window and its toolbar buttons by role and
  name, the taskbar, the editor as an AXTextArea with the document's text
  and selected range; AXPress on Bold bolds the selection; setting the
  selected range and the selected text edits the document; AXFocused on a
  toolbar button moves the focus and the application reports it.
  `yore.a11y.debug` = "1" traces publications and actions (`[native-a11y]`).
- **Not verified here:** an out-of-process AX client (VoiceOver itself). In
  this environment every system-wide AX call failed with
  `kAXErrorCannotComplete`, even against Finder, though
  `AXIsProcessTrusted` was true; the test therefore reads the tree through
  the NSAccessibility protocol in-process (`ax-inprocess.test.mm`), which is
  what AppKit's AX server answers clients from. A VoiceOver pass on real
  hardware is for Eric (the Goal allows physical verification to be his).
  Hit testing (`accessibilityHitTest`) is AppKit's default over these
  elements.

## Every Page repro on both renderers (box 7)

The older `docs/repros/page-*.mjs` journeys were browser-only: they imported
the services by root-absolute URL and mixed model checks with DOM reads.
Their model halves now import relatively and are exported functions, so
the browser runs them through `docs/repros/page-repros-browser.ts` (raw
CDP: trusted keys and `Input.insertText`, one JSON object) and the native
desktop through `scripts/native/page-repros-gpu.test.ts` (the same modules,
SDL events for input), with the same expected values:

- run as written in both: `page-failed-open` (`probeFailedOpen`),
  `page-persistence` (`probePersistence`), `page-owner-retirement`
  (`probeOwnerRetirement`), `page-checkpoint` (its three probes),
  `page-share-checkpoint` (seed cancellation and publication ordering);
- shared state, each host's input: `page-navigation` (`prepare` +
  Shift+Down + `inspectModel`), `page-shared-production` (`prepare`, type
  "Typed ", `finish`), `page-review-threads` (Cmd+Z undoes one step through
  Page's history once);
- DOM-only by nature: `page-share-checkpoint`'s `probeRichReceiveDocument`
  (the DOM projection; the Skia surface's remote receive is
  `page-share-gpu.test.ts`'s), `page-review-threads`' context-menu findings
  (the shared target is `rich-context-target.test.ts`; the native menu is
  `page-clipboard-gpu.test.ts`'s) and `page-shared-production`'s
  `rejectInput` (a browser `beforeinput` type no native path produces).

What running them found:

- **The repros no longer ran in the browser.** Three called
  `surface.setHtml`, which the shared owner refuses ("Rich text document
  commands require the shared owner"). They now use `receiveHtml`, the
  admission that keeps the save baseline.
- **Native refused a document the browser opens.** The shared sanitizer
  keeps attributes such as `title`, so `<P title='…'>` (the persistence
  repro's source) opened in the browser and was refused natively by name.
  `INERT_ATTRIBUTES` (`rich-page-vocabulary.ts`: `title`, `lang`,
  `translate`) are carried by the native profile; a paste still drops them.
  `class`, `id` and `data-` stay refused: in the DOM they can match the
  toolkit's own rules. Gap: the DOM shows `title` as the browser's tooltip,
  Skia shows none.
- **A sub-pixel tie.** Shift+Down from after "fi" lands within 0.1px of
  the midpoint between "s" and "se" on the next line; Chromium and Skia
  broke it apart (offset 12 against 13). The journey starts after "fir",
  where the nearest boundary is clear; both land on 13.

## Goal progress and how to resume

Kept current at the end of every step so a fresh agent can resume from this
file alone. Box numbers are the Goal's.

**Merged:** #1488 (mount), #1489 (2a native input), #1524 (2b clipboard,
context menu, find), #1530 (3a blocks and inline marks), #1535 (3b tables
and Tab), #1561 (3c embeds and floats), #1656 (3d exports, counts, the
document window natively, Skia form controls, hugging rows), #1676 (3e text
drag and drop), #1677 (4 native Print), #1680 (5 foreign paste and merged
cells), #1683 (6 file drops), #1690 (7 collaboration over native WebRTC).
Step 8 (accessibility) is #1692, `feat/page-native-accessibility`. Work continues on branches from
`origin/main`, one PR per step.

**Decided (goal box 9):** native Print → macOS print dialog via a host print
seam; foreign paste → normalize in shared code, admit colspan/rowspan;
SkParagraph → a shared `vendor/canvaskit/patches` patch, both rebuilt; file
drag → a generic drop contract (image → inline image object, other → link);
collaboration → vendored libdatachannel over Bun FFI behind Trystero's
`RTCPeerConnection` seam; accessibility → an NSAccessibility bridge for the
whole desktop. Nothing is open for Eric.

**Exact state at hand-off (2026-10-14, after #1683):**
- Main has steps 1–6. Nothing is in flight; no branch carries unmerged work.
  Read "Native Print (step 4)", "Foreign paste and merged cells (step 5)" and
  "File drops (step 6)" for what each did and its gaps.
- **Tools:** the per-app native sweep is `scripts/native/app-sweep.ts`
  (one desktop process per app; diff two runs with
  `scripts/visual/png-diff.mjs`). Native GPU journeys:
  `scripts/native/page{,-blocks,-document,-editing,-clipboard,-drag,-print,-paste,-file-drop}-gpu.test.ts`
  (13 tests); their browser halves are in `docs/repros/` (`page-blocks.mjs`
  `runSpans`/`runPaste`, `page-print.mjs` + `print-to-pdf.ts`,
  `page-file-drop-browser.ts`, `page-editing-browser.ts`). The FFI library
  built from main is `~/Library/Caches/Yore Native/pc-agent-ffi`
  (`pc-agent-build-ffi.mjs` rebuilds it; rebuild after any change under
  `sdk/platform/native/`).
- **Rulings recorded in the Goal (box 9)** include one change to the plan: a
  dropped file's `file:` link shows the file in Filer rather than opening it.
- **Step 8, accessibility** (#1692, `feat/page-native-accessibility`): see
  "Native accessibility (step 8)". Its FFI library is built into
  `~/Library/Caches/Yore Native/pc-agent-ffi-a11y`
  (`pc-agent-build-ffi-a11y.mjs`).
- **Step 7, collaboration** (#1690, merged): see
  "Collaboration over native WebRTC (step 7)". The library is built at
  `~/Library/Caches/Yore Native/rtc/lib/libyore-rtc.dylib`.
- **Step 9, the SkParagraph patch** (#1695): the
  shared `css-line-height.patch` now also drops TextLine's half
  letter-spacing line shift and counts a baseline shift once, both under the
  CSS metric policy only (`vendor/canvaskit/CSS-LINE-HEIGHT-PATCH.md`).
  CanvasKit was rebuilt with `build-source.sh` (the WASM's pinned hash
  updated; loader and declarations unchanged) and native Skia with
  `build-skia-dependencies.mjs --build`. Page's caret probes now match
  Chromium within 0.5px, the sub/superscript line included (it was 9.5px
  off), and the first caret sits at the content edge.
- **Next steps, in order:** the box
  6 leftovers (tall-object caret, Find field × clear button and Find button
  pressed state, browser PDF export, browser Page printing 0.933× small,
  native Print of non-document widgets, a pasted table landing inside the
  current paragraph). Fixed since: native shutdown closing Page's editor
  before its last save (#1693: the installed-apps
  provider's session end now `retireApp`s each app — its onQuit awaited —
  instead of `killApp`, `page-shutdown-save-gpu.test.ts`); Skia paragraph
  long-word breaking landed in #1688 (check the native Filer preview of a
  selected file against it).
- **CI note (2026-10-14):** main's CI for #1677 hung in `bun run test`
  after `desktop-runtime-context.test.ts` for 1h40m (no `timeout-minutes`,
  so the default 6 hours) and blocked the single lima runner; it was
  cancelled and re-run. The PR's own run of the same tests took 3 minutes.
- **Found outside Page, not fixed:** Tasks hangs the native desktop on
  main (the process spins a core and ignores SIGTERM after `show()`);
  Settings ▸ Packages BSODs natively ("caches is not defined"); `scripts/native/text-editing.test.ts` "Metal editor
  realizes shared selection…" fails on main; `native-desktop-catalog-child`
  tests fail on main ("Unknown app: calc", #1651 fallout); 20Q fails
  natively with "Cannot resolve auto to an absolute layout length"; plain
  Cut leaves an empty `<b></b>` behind.

| Box | State |
|---|---|
| 1 Nothing refused | 3a done: lists, quote, code, rule, alignment, margins, links, u/s/sub/sup, highlight (see "Blocks and inline marks"). 3b: tables (no colspan/rowspan/nested tables yet — refused by name; tables pasted from spreadsheets commonly carry `colspan`, so that is the likeliest next refusal a user meets). 3c: FancyText and Clipart, inline and floated (see "Embedded objects and floats"). Box 1 is done for Page's own vocabulary. Step 5: foreign paste is normalized into Page's vocabulary in shared code (both renderers) and merged cells (colspan/rowspan) are laid out natively. Still refused by name: nested tables. |
| 2 Full native editing | 2a/2b done; link open done (3a); Tab in lists and tables done in both renderers (3b). Embed insert/select/delete and object layout done (3c; browser Page has no object resize). Text drag and drop done in both renderers (3e). File drops (step 6): Filer, desktop and OS files onto Page in both renderers — images as pictures, other files as links Filer shows. |
| 3 Commands/exports | 3d: Markdown, HTML (plain and standalone), PDF, styled blocks, counts, document-window menu, versions/revert, drafts, rename-follow and close prompt all work natively (`page-blocks-gpu.test.ts` exports journey, `page-document-gpu.test.ts`); nothing is refused by name any more. Print works natively for documents (step 4, macOS print panel). Left: Print of non-document widgets natively (refused by name). |
| 4 Collaboration | Done (#1690). Step 7: native WebRTC (libdatachannel over Bun FFI behind Trystero's `rtcPolyfill`); a native Page hosts and joins YoreLink sessions with a browser Page over the real YoreNet, edits both ways (`page-share-gpu.test.ts`). |
| 5 Accessibility + 0.21px | Step 9: the shared SkParagraph patch removes the 0.21px line shift and the doubled baseline shift in both builds. Step 8: the whole desktop's retained tree is exposed to macOS accessibility (roles, names, values, focus, text ranges of fields and Page's editor; AXPress and AXFocused route to shared behavior), verified through the NSAccessibility protocol in-process (`accessibility-gpu.test.ts`); a VoiceOver pass on hardware is Eric's to confirm. Skia patches live in `vendor/canvaskit/patches/css-line-height.patch`, shared by native Skia and CanvasKit (`build-skia-dependencies.mjs` checks they match); there is no codebutler/skia fork. |
| 6 Known bugs | Counts fixed in 3d (both renderers count from the presented tree). Browser PDF export loses Page's styles (html2canvas and the shadow root) — found in 3d, not fixed. Select and text-field frames and Select labels realized natively in 3d. Left: native caret beside a tall object spans the line box; the native Find field has no × clear button and the toolbar Find button no pressed state. Fixed in 3d: typing in Page's Find field toasted "Could not apply the editor operation" (also on main) — each keystroke selects a match with offsets from the presented state, and a selection still in flight had already moved the revision; `selectText` now queues the select and refuses it only if the text changed. Fixed: native desktop teardown ran the installed-apps provider's `killApp`, which disposed windows before Page's async `onQuit` flush reached the editor ("Skia rich-text editor is retired"); its session end now uses `retireApp`, which awaits onQuit. Found outside Page: 20Q fails natively with "Cannot resolve auto to an absolute layout length". Fixed in 3a: Quote paragraph style threw in both renderers; native caret query crashed the pump during a window resize. |
| 7 Verification | Editing (`page-editing-gpu.test.ts`, `docs/repros/page-editing-browser.ts`), clipboard/find (`page-clipboard-gpu.test.ts`), document window (`page-document-gpu.test.ts`), exports (`page-blocks-gpu.test.ts` vs `page-exports.browser.json`), blocks, tables + Tab, objects + floats (`page-blocks-gpu.test.ts`, `docs/repros/page-blocks.mjs` `run`/`runTables`/`runFloats`/`runObjects`, light + dark). |
| 8 Shipped | #1488, #1489, #1524, #1530, #1535, #1561, #1656, #1676, #1677, #1680, #1683, #1690 merged. |

**How to run things here:** FFI library `~/Library/Caches/Yore Native/pc-agent-ffi/libyore-skia.dylib`
(`YORE_SKIA_FFI_LIBRARY`; built with SkSVG and ANGLE — rebuild with
`bun "~/Library/Caches/Yore Native/pc-agent-build-ffi.mjs"`, which calls
`scripts/native/build-skia-ffi.mjs` against the SVG-enabled Skia cache
`~/Library/Caches/Yore Native/pc-agent-skia-svg` and the ANGLE cache
`pc-agent-angle` beside it, after native source changes; ~30 s. Not under
`/tmp`: macOS's periodic cleaner deleted the earlier caches there); GPU tests also need `YORE_SKIA_GPU_TESTS=1` and must
run unsandboxed; the share journey also needs `YORE_RTC_LIBRARY` and
`YORE_SHARE_BROWSER=<agent-browser session on a dev-server desktop>` (SDL needs the display); `YORE_NATIVE_PAGE_SCREENSHOTS=<dir>`
saves PNGs. Browser: `python3 dev-server.py <port>` from this worktree (8751 for step 3), one agent-browser session
(`pc-blocks`), raw CDP for chords/IME/click counts (see
`docs/repros/page-editing-browser.ts`). SDL3 event layouts and key codes are in
`scripts/native/page-editing-gpu.test.ts`; push `SDL_EVENT_WINDOW_FOCUS_GAINED`
(0x20e) before text input.

**Architecture map:** port `sdk/platform/renderer/skia-rich-text.ts` (commands,
input, paint) → `skia-rich-surface.ts` (presentation, geometry, provisional
selection) → `skia-rich-document.ts` (shaped paragraphs; tree↔paragraph
positions) ← `skia-rich-profile.ts` (the admitted subset and its layout). The
renderer (`skia-renderer.ts`) routes `keyDefault`, `textInput`,
`editingTarget`, pointer, wheel and focus to the port. Shared, renderer-neutral
modules: `rich-editor-key.ts`, `rich-text-input-type.ts`, `rich-text-words.ts`,
`rich-rendered-text.ts`, `rich-text-embeds.ts`. The DOM counterpart is
`dom/rich-text.ts` + `dom/rich-text-input.ts`.
