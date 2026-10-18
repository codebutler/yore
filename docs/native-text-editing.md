# Native Text editing: investigation and feature inventory

This is a working acceptance inventory, not a completion report. Both DOM and
native Skia now use the shared TypeScript editing session; the old browser view
engine is no longer mounted. Feature parity and acceptance work remain, so the
branch is available for draft review in [PR #1400](https://github.com/codebutler/pc/pull/1400),
not merge acceptance. The master native epic remains open.

## Source of requirements

- `apps/text/{help.md,manifest.ts,index.ts,view.ts,text-model.ts,share.ts}`:
  user journeys, app configuration, persistence and collaboration.
- `sdk/gui/internal/widgets/code-editor.ts`, `sdk/gui/code-editor-commands.ts` and
  `sdk/platform/renderer/code-editor-contract.ts`: public operations and state.
- Historical `sdk/platform/renderer/dom/code-editor-vendor.ts` (before its retirement): browser behavior,
  including behavior enabled by CodeMirror extensions and keymaps.
- `sdk/gui/internal/editing-session-contract.ts`: editing lifetime, observations,
  replacement requests, composition and acknowledgement ownership.
- `sdk/system/documents.ts`: shared document chrome and awaited close protocol.
- [Master epic #1264](https://github.com/codebutler/pc/issues/1264).

The browser is the comparison baseline. A file extension accepted by Text is
not a promise of a syntax grammar. Today `languageForPath` selects Markdown,
HTML, JSON or Wren; other extensions use plain text.

## Required editing behavior

“Partial” below means draft implementation with incomplete acceptance evidence.
“Open” means implementation or verification remains. Neither means supported.

| Feature | Native draft status | Acceptance needed |
| --- | --- | --- |
| Document reads, insertion, replacement, deletion and selection replacement | Partial | Same commands, change provenance and resulting bytes as browser |
| Caret and directional selections | Partial | Focus, blink, clipping, scaling, window movement and transforms |
| Unicode navigation and deletion | Partial | Combining marks, surrogate pairs, emoji sequences, CRLF and mixed scripts |
| Keyboard movement and selection extension | Partial | Character, word, visual line, document, Home/End and Page Up/Down; platform modifiers |
| Wrapped vertical movement and remembered horizontal position | Partial | Visual rows, short/long lines and proportional fallback glyphs |
| Pointer selection | Partial | Click, Shift-click, word/line clicks, drag, outside autoscroll and context-menu targeting |
| Local multiple carets and rectangular selections | Partial | Existing browser enables both; normalize overlaps, edit all ranges atomically, restore selections on undo |
| Indentation and structural typing | Partial | Tab/Shift-Tab, Escape then Tab focus escape, indentation on input, bracket matching and closing |
| Undo/redo and named history | Partial | Group typing, bound memory, preserve selections, one transaction for apply-edits, redo invalidation and history menu parity |
| OS clipboard | Partial | Actual SDL/macOS copy/cut/paste preserves Unicode, CRLF and tabs; undo and read-only paths verified. Physical/inter-application acceptance remains open |
| IME/composition and dead keys | Partial | Provisional text stays out of document/save/history; commit once; cancel, focus loss, replacement and candidate position |
| Keyboard/text-event arbitration | Partial | No duplicated text; shortcuts do not suppress committed IME input |
| Read-only and focus ownership | Partial | Keyboard, pointer, commands, paste and remote trust transitions; no input to stale/inactive/modal-blocked targets |
| Horizontal/vertical scrolling and wrap preference | Partial | Reveal caret, wheel/trackpad, resizing, long lines, selection and IME geometry |
| Syntax highlighting | Partial | Shared classified ranges for current four languages, theme parity, incremental updates and stale-result rejection |
| Find/replace | Partial | Existing search keymap/panel, next/previous matches, selection and undo semantics |
| Line numbers, active line, placeholder and gutters | Partial | Honor configured state and clipping; never silently accept an unpainted feature |
| Folding and bookmarks | Partial | Existing shared commands, navigation and position mapping through edits |
| Large documents | Open | Bounded history, avoid full-document work per caret read/frame, measure layout and parsing against existing budgets |
| Accessibility and text services | Open | Audit browser semantics and native service exposure; document unsupported services explicitly |

Syntax highlighting is derived presentation; it must not rewrite the document.
The draft vendors focused, pinned headless state and Lezer bundles through the
repository build recipe, with licenses and provenance. The browser now uses a
DOM projection of the same editing session as native; the unused legacy view and its collaboration adapter have been retired.
Known-good revisions and unchanged vendor artifacts remain available for parity comparisons.
Existing vendor artifacts remain untouched.

## Collaboration is also existing Text behavior

`apps/text/share.ts` already uses Y.Text, Yjs Awareness, Y.UndoManager and
YoreLink. Browser bindings render collaborator selections/carets. These are
distinct from one person's multiple local carets; the shared architecture must
represent both.

| Feature | Native draft status | Acceptance needed |
| --- | --- | --- |
| Host/join/invite and share status | Open | Existing single-share policy, participants, identity names/colors and status changes |
| Concurrent document edits | Partial | Browser/native peers converge through existing Y.Text authority; no second collaboration engine |
| Remote carets and selections | Partial | Awareness with stable Yjs-relative positions; names/colors, range mapping, departure cleanup |
| Local selection sets while collaborating | Partial | Local edits remain one transaction; presence does not become document content |
| Collaborative undo | Partial | Undo local authored changes without undoing another participant's work |
| Trust/read-only changes | Open | Peers cannot edit before verified host; existing host-loss behavior preserved |
| Save ownership and teardown | Open | Persist authoritative shared text; detach bindings before destroying document; await teardown and preserve failures |

The shared session now binds the existing Y.Text and per-user undo manager.
Model tests cover offline concurrent convergence, remote relative selections,
multiple local carets, undo and disposal. Actual browser/native network journeys
remain unverified; these tests are not evidence that multiuser editing is complete. Existing v1 does not automatically rejoin a
dropped session; this work must not imply that it does.

## Text and document journeys

| Feature | Native draft status | Acceptance needed |
| --- | --- | --- |
| Open/edit/save/close/reopen | Partial | Actual shared desktop/VFS flow, same inode and exact text, fresh-process reopen |
| Empty files, newline forms, tabs and final newline | Partial | No silent normalization or added terminator; unchanged open/save is lossless |
| New drafts, restoration and promotion | Partial | Fresh-process restoration, exact bytes/identity, dirty policy and title-input promotion via native pointer samples verified; Cancel/Delete dialogs and awaited native teardown verified; physical input acceptance remains |
| Rename, move, duplicate, recents and open dialog | Partial | Native rename/move/parent-folder rename, cached reopen, unsaved-content duplication, Open picker and Recents reuse verified; physical input acceptance remains |
| Debounced autosave and explicit save | Partial | Serialize writes, flush before close/quit, retain failure identity and avoid lost last edit |
| History, named versions and revert | Partial | Native `/Home` SQLite sessions, named checkpoints and restore work through the app VFS; Text's code-editor surface and native History UI acceptance remain open |
| Status bar and wrap setting | Partial | Line/column, words/chars, selection updates and persisted preference |
| Markdown/HTML preview and split preference | Open | Existing native WebView limitation is a separate explicit capability gap; no generic webview fallback |
| Speak/stop and voice selection | Partial | Native Speak, Voice menu selection/persistence, direct close, quit and window ownership verified; physical menu interaction and listening remain |
| PDF/Markdown export | Partial | Native Text title-menu export through the save picker preserves Markdown bytes and produces PDF containing edited text; both survive fresh-process reopen. Physical interaction and PDF visual/Unicode fidelity remain unverified |
| Scripting verbs | Partial | new, insertText, appendLine, setContent, content without raising window, awaited save |
| Close, app quit and failed teardown | Partial | Exact awaited disposal, no late callbacks/stale editing sessions, no forced exit or swallowed failure |

Preview, speech, export and version storage must be accounted for even when their
host capability is outside the editor engine. Their presence in this inventory
does not claim they have been implemented or remove them from the master epic.

## Wider CodeEditor contract

Other apps configure completions (including additional edits), diagnostics,
separators, breakpoints and movement, execution markers, hover expressions and
data-tip links, signature help, symbol highlights, semantic tokens, inlay hints,
code actions, folding ranges and command-line submit/history behavior.

Every configured field and command needs explicit admission and runtime behavior.
Enabling a basic native CodeEditor must not silently enable those consumers.
These features are inventoried shared-contract dependencies, not a claim that
Text alone requests every IDE feature. Capability checks must also cover state
updates after mounting, not only initial admission.

## Proposed shared architecture

1. Keep the existing editing-session lifetime and replacement protocol. Shared
   GUI policy owns document transactions, selection sets (with a primary range),
   navigation intentions, undo grouping and command semantics. Browser and
   native adapters must conform to this protocol rather than drift into separate
   editors. The current native draft is not yet that complete conformance.
2. Keep committed document, provisional composition, syntax ranges and remote
   presence distinct. Every asynchronous result identifies its session and
   document revision. Local changes map selections and decorations; stale
   results cannot replace newer state.
3. Use existing Yjs/YoreLink authority for shared documents and relative
   positions for presence. Attach a host-neutral collaboration binding to the
   same editing transactions; preserve per-user undo origins.
4. Host adapters supply shaping, hit tests and visual-row geometry, painting,
   platform input, clipboard and IME candidate placement. Native uses actual
   Skia/Metal and SDL3; storage remains the existing system service.
5. Reuse shared application/document lifecycle. Await save and disposal through
   existing hooks. Keep unsupported services explicit and errors identifiable.

The transaction store now uses persistent text and bounded inverse-change history,
selection sets and replacement acknowledgements. Native shaping retains cached
paragraph blocks and maps document/presentation offsets (including inlay
labels). Initial full-document measurement and mapping costs still need
large-file work.
Pointer/caret geometry uses the existing window transforms. Browser replacement
is active, with comparison/acceptance work still open. Completion, search,
folding, gutters, hover/data tips, signature help, inlay hints, semantic ranges,
paired typing and bracket matching have implementations and targeted evidence.
Remaining work includes complete keymap/command parity, large-file performance,
network collaboration journeys, physical IME acceptance and accessibility.
Rich text for Page is the authorized stacked follow-on, not completed work.

## Upstream wasm-editor investigation

Inspected read-only at commit
`5f036d812bb5844478a9541c9ab270c6bb94d413` in
[tantaman's wasm-editor](https://github.com/tantaman/tantaman.github.io/tree/5f036d812bb5844478a9541c9ab270c6bb94d413/packages/wasm-editor).

- Handwritten WAT engine with a flat gap buffer of 32-bit cells (UTF-16 text
  plus rich-text metadata), paragraph terminators and a bounded transaction undo
  log. Its rich-text/Markdown serialization is not Yore's exact plain-document
  storage model.
- DOM frontend uses contenteditable/beforeinput and reconciles composition;
  canvas frontend uses a hidden textarea and forwards composition into WASM.
  Layout/hit testing and display lists support graphical rendering.
- Browser rendering includes WebGPU and a CPU framebuffer fallback. Rust desktop
  uses wasmtime, winit, softbuffer and arboard; this is not Yore's SDL3/Metal host.
- Tooling includes wabt, fontkit, TypeScript, Vite, ws and font packages. The
  desktop also uses png. Surrogate-aware movement is not proof of full grapheme,
  bidirectional text or physical IME acceptance.
- No license file was found in the inspected tree; the package is private and
  lacks a license declaration. No upstream implementation has been copied or
  adopted. Shared-engine/host separation and explicit composition/display-list
  boundaries are useful architectural evidence, not suitability proof.

## Verification ledger

Focused model tests cover directional and multiple selections, grapheme deletion,
preedit isolation, replacement acknowledgements, bounded undo, indentation,
syntax, collaboration convergence and relative cursor awareness. Conditional
Metal tests cover ordinary Input selection and Text rendering with syntax,
line numbers and inlay labels.

The actual shared native desktop/VFS journey edits a CRLF/tab document, preserves
its inode, awaits save on close, injects a write failure with exact error identity,
then saves and reopens in a fresh process. Disposal leaves zero native resources.
It passes both direct synthetic renderer input and the optional test-only SDL
queue probe (`YORE_TEXT_EVENT_PROBE`), including preedit, commit, Cmd-Z/redo,
focus-loss cancellation and a queued late commit. Neither is physical HID or an
operating-system IME candidate-session acceptance test.

Browser checks use pinned `bunx agent-browser`, isolated before/after sessions,
and reference revision `e4fe5a3bb3b83102db1e3e2f0863e845f3310daa`.
Complete screenshots were inspected for plain Text, Unicode/tabs, save/reopen and
Markdown preview. Plain Text renders matched; the preview content matched but
window placement differed, so that pair is not a pixel-equivalence assertion.

Still required: systematic rows above; named isolated native profile; large-file
budgets; completed shared DOM replacement and feature parity; physical IME and
accessibility evidence; all four final repository gates without relaxing budgets.
Final review also requires the same-PR development blog and screenshots attached
using `gh pr edit --attach`. The previous full test run had 6473 passes, 20 skips,
and one outdated eager-preview test failure, since corrected; a new full run is
required after implementation completes.

Lifecycle integration is owned by #1393 (including follow-up `95422b28e`). This
branch does not merge or duplicate that work. After integration, native should
advertise `textInput: true` only when ordinary toolkit editing is verified, and
journey callers must await `startNativeDesktop(...).ready`. External OS file
drag/drop is owned by the separate peer; editing changes remain localized.

## Current DOM migration checkpoint

The active DOM CodeEditor now projects `TextEditingSession` through the mounted
root's `editing` sink. It no longer creates CodeMirror EditorView or a second
Yjs binding. The previous adapter is available only in the temporary research
file `/private/tmp/yore-legacy-code-editor-adapter.ts`; the old vendor adapter
source remains for extracting remaining pure helpers and comparison tests.
This is an unfinished migration, not browser feature parity.

The new DOM adapter has actual browser evidence for opening a saved document,
typing, shared undo/redo, and pointer placement through the window shadow root.
It projects syntax/inlay spans, selection sets, remote presence, bookmarks,
line numbers, placeholder, composition underline and signature help. Overlays
still require systematic browser verification. Its current controlled textarea
input bridge and DOM range geometry need IME, accessibility and large-file work.

A pointer-then-uppercase-key test produced runaway repeated characters and an
unresponsive isolated browser. That browser was closed. The subsequently
instrumented fresh reproduction on a short file produced exactly one trusted
beforeinput and one transaction for each lowercase/uppercase keypress. Root
cause is not yet established; do not describe that regression as fixed.
Diagnostics are gated by `localStorage["yore.editor.inputDebug"] = "1"` and log
`[editor/input]` keydown, beforeinput, shared apply/applied phases and lengths.
Current verification session is `text-25n-after`, server port 8031; reference
session `text-25n-before`, server port 8032. Screenshots remain under private tmp.

Priority remaining implementation: resolve that input regression; finish shared
search/replace, completion and command-line policy; folding and gutter actions;
structural typing and full pointer/scroll behavior; remove obsolete view-engine
paths after parity; exact sharing teardown and performance/accessibility checks.
The full goal remains active. #1393 merged at
`04ff516ada5468b3eeef6974f5cede63a4d59147`; #1394 drag/drop remains separately owned
and must not be integrated while unfinished.

### Shared search implementation

`editor-search.ts` now owns literal/regex and case/whole-word matching, match
navigation, and capture-aware replacement strings. TextEditingSession applies
Replace All as one original-offset transaction and routes native search field
input through child TextEditingSessions, isolating query composition/history
from the document. DOM and Skia panels consume the same search state/actions.

Verified this increment with model tests (including zero-width Unicode regex
matches, invalid regex, captures, wraparound, read-only and undo), actual browser
Find/Replace/Close/Undo, and a conditional Metal search/edit/undo fixture with
zero native resources after disposal. Complete screenshots were inspected at
`/private/tmp/text-shared-search.png` and
`/private/tmp/yore-native-text-editor.png.search.png`. The native fixture uses
synthetic renderer input, not physical keyboard/IME evidence. Native search
pointer controls, small-window layout and keyboard traversal still need broader
acceptance coverage. Regex execution currently runs synchronously and needs a
large/adversarial-query performance review before completion.

The repeated-key regression did not reproduce on a fresh short document or on
a fresh copy of the original Unicode/tab document shape. Both uppercase and
lowercase pointer-then-key sequences generated one input event/transaction.
The earlier failure remains unexplained; diagnostics remain available.

### Follow-on scope and paragraph coordination

The user authorized rich-text editing after CodeEditor, in a stacked PR, to
unblock native Page. Preserve structured documents and existing browser behavior;
this is now required follow-on work, not an unsupported capability to leave
indefinitely. Neither PR is authorized to merge.

The file drag/drop peer exposed DesktopIconLabel's `wordBreak('break-word')`.
This branch now permits SkParagraph emergency wrapping for that explicit mode,
including min-content measurement from indivisible shaped runs. Normal wrapping,
nowrap, break-all and wrapAnywhere retain their separate behavior/admission.
CanvasKit paragraph tests pass; an actual native FFI test passes 23 assertions
for long labels, word wrapping, nowrap, caret/hit offsets and zero resources.
This is paragraph evidence, not full Filer or SDL drop acceptance. The peer's
file-transfer targetRevision guards remain separately owned.

Browser textarea reconciliation now preserves unchanged CRLF/bare-CR bytes and
commits the changed span plus final directional selection in one undo step.
Uncancelable beforeinput waits for the input event to avoid applying twice.
Focused reconciliation/session tests pass (18 tests, 76 assertions). Browser
acceptance of this increment remains pending; it does not establish a fix for
the earlier unexplained repeated-key incident.

### Completion and command-line increment

Shared editing now emits one-shot submit/history intents through widget-kernel's
existing application events. Completion resolves the existing symbol/member/type
scope, filters prefixes, handles Ctrl-Space, arrows, Escape and acceptance before
command-line Enter, and applies additional import edits in one undo transaction.
DOM and Skia now project the list, selected option and documentation; native
admission permits these implemented fields. Model tests pass (19 tests, 93
assertions across completion and session tests). The actual Metal fixture passes
27 assertions including application callbacks, acceptance/undo and disposal;
its full completion screenshot was inspected. Browser interaction, large scopes,
additional-edit staleness and full completion parity still require verification.

Browser completion acceptance is now verified in the isolated pinned
agent-browser session: actual typing opens Console, first Enter accepts without
submit, second Enter submits Console. The full screenshot at
`/private/tmp/yore-browser-completion.png` was inspected. Fresh scope identity
refreshes an open list before acceptance; moving the caret away closes it, with
model regression coverage. Mixed-line-ending reconciliation was also verified in
the browser with a synthetic replacement-input event, followed by a real undo
shortcut: unchanged CRLF and bare CR survived, then exact original bytes returned.
This is not physical HID/OS IME acceptance evidence.

### Folding increment

Shared fold ranges now track edits/undo, fold-all chooses innermost regions, and
selection reveals hidden text. DOM and native projections replace hidden spans
with an ellipsis while retaining original document bytes and offset maps. Both
renderers expose fold gutter controls. Model fold tests pass; the Metal fixture
passes 29 assertions, and its complete fold screenshot was inspected. Browser
inspection confirmed the folded content, then caught overlapping line numbers
and controls; the DOM gutter width was corrected and buttons moved out of the
aria-hidden decoration layer. That final browser correction still needs reload
verification. Fold pointer/keyboard navigation and composition interactions need
broader coverage before parity is claimed.

The last full gate run before folding passed: lint, format check, typecheck,
6495 tests with 20 conditional skips and zero failures. These results do not
cover the subsequent folding changes; typecheck is running again.

Fold gutter reload verification now passes: controls no longer overlap line
numbers, are present in the accessibility tree, and expanding a fold preserves
exact source text. The complete corrected browser screenshot was inspected.
A further change makes gutter buttons respond to click/keyboard activation and
preserve editor focus; composition tests verify folded selections reveal before
preedit and fold toggles cannot hide active composition. These changes are model
and browser-control evidence, not OS IME acceptance.

Shared line-marker retention is underway for breakpoints, separators, execution
and code actions. It maps offsets through edits and emits existing breakpoint-
moved events through widget-kernel. Tests cover typing/undo, authored document
echoes, and removal of a deleted line's breakpoint. Renderer gutter realization
is not yet implemented for these fields, so native admission remains explicit.

### Gutter realization increment

DOM and native now draw mapped breakpoints, execution-line highlighting,
procedure separators and code-action buttons. Gutter actions use shared intents
and existing toolkit application events; native admission permits these fields.
Model tests cover mapped line identity and reject code actions on unmarked lines.
The Metal fixture passes 31 assertions including direct renderer gutter inputs,
callbacks and disposal; `/private/tmp/yore-native-text-editor.png.gutter.png` was
inspected in full. This does not yet cover native pointer hit testing of gutters.
Pinned browser clicks on breakpoint and code-action buttons reported line 2 and
left the exact document unchanged; `/private/tmp/yore-browser-gutter.png` was
inspected in full. Typecheck passed before the last fixture/drawing refinement;
final gates remain required after all changes.

Native gutter pointer coverage now passes through the mounted root receipt after
moving the window: breakpoint and code-action hits still report line 2 and leave
the exact source untouched. The fixture passes 38 assertions. Samples remain
synthetic native pointers, not physical HID. A run exposed fixture-generated
presentation backpressure before those checks; the fixture now observes
`window.poll().inFlight` and waits for capacity before manual ticks/captures.
It does not retry failed draws, relax budgets, or raise the two-frame queue limit.

### Hover increment in progress

Shared hover input resolves the existing expression scanner and emits the
existing code-editor-hover event only when identity changes. Data tips are shown
only for matching line/column anchors; link intents validate the live tip.
Typing, selection, focus loss and composition retire hover. Two model tests
pass (12 assertions). DOM now schedules expression hover, renders bounded tips
and routes Help-link actions. Browser acceptance and native hover routing/tip
rendering remain unfinished; native data-tip admission is still explicit.

Native hover now routes mounted-root pointer motion into the shared expression
model after a dwell, preserves the popup when entering it, and retires timers
on editor disposal. Metal tips show application text/detail/link within the
editor box. Native admission now accepts the complete existing CodeEditor state
shape; that admission is not a claim of complete behavioral parity. The native
fixture passes 41 assertions including pointer hover, application answer, direct
link intent and pointer-leave cleanup. The final sized/bordered tip screenshot
was inspected in full. Native link hit testing still needs pointer coverage.
Browser pointer hover and actual Help-button click passed; the application got
the correct anchor followed by null hover. Its complete screenshot at
`/private/tmp/yore-browser-hover.png` was inspected. Multiline expression scanner
limitations, diagnostic hover, timer races and lifecycle/performance audits remain.

Native tip-link pointer coverage now passes through the mounted root: entering
the popup preserves hover, clicking its link reports the source anchor and
clears hover. Delayed hover is cancelled on document changes and input changes
in both adapters. The Metal fixture passes 44 assertions including a pending-
hover/document-replacement regression. This remains synthetic pointer evidence.

Native tip-link hit testing and delayed-hover replacement tests now pass (44
fixture assertions). Both adapters cancel delayed hover on edits and document
projection changes. Text sharing teardown remains a concrete open issue:
`onAppWindowClose` is a synchronous notification and cannot await stopSharing;
normal document close has an awaited DocumentCfg.beforeClose seam, while peer
windows need the corresponding semantic pre-close hook. App onQuit also starts
stopActiveSession without awaiting it. Fix these together with share-session
startup/retirement ownership, not by making the notification callback async.

### Sharing retirement increment

Text now awaits sharing retirement in the document beforeClose policy, peer
window close override, and app onQuit, rather than the synchronous close bus.
Peer stop delegates content destruction to its semantic Window. Retirement uses
one retained receipt, attempts all cleanup, waits for the pending transport join
and leave before destroying Yjs objects, and retains exact single-error identity.
Late transport callbacks close over their own session and cannot mutate a newer
session. Setup after a closed window cleans allocated resources and rejects.
Three focused tests pass (16 assertions: retirement concurrency/reentrancy,
error identity, existing view). Remaining: serialize competing starts and
pre-session cancellation, inject real share transport failures in integration,
and verify close/quit journeys. This increment is not full sharing acceptance.

Sharing startup now has a serial owner with explicit cancellation. New starts
cancel pending predecessors; close/quit await unpublished starts as well as
published sessions. Cancellation checks after identity, room derivation,
registration and transport join prevent late attachment. Five focused tests
pass. An isolated-process integration probe imports the actual share module,
uses real Y.Doc/Awareness objects and controlled transport promises, verifies
join/departure ordering and exact injected join-error identity, then exits
naturally. This does not establish real relay/network collaboration acceptance.

### Caret reveal verification checkpoint

The long-document DOM fixture (100 lines, 200-character lines, caret at line
100/column 150) exposed a presentation-coordinate defect: reveal succeeds after
window presentation settles, but not during opening. DOM ranges include the
window's perspective rotation while CSS scroll and overlay positions use layout
pixels. An initial scale-only normalization remains insufficient for perspective;
the animated case is explicitly not verified. The next correction must account
for projective coordinates, including selection overlays and popup anchors,
rather than delay input until the animation finishes.

Paragraph emergency-wrap coordination was rechecked: seven CanvasKit paragraph
tests pass (81 assertions), and the native FFI paragraph test passes (23
assertions). The isolated implementation/test patch is in
`/private/tmp/yore-paragraph-break-word.patch`; actual Filer drop verification
belongs with the file-transfer integration. The latest full suite completed with
6507 passes, 20 conditional skips, and zero failures, before the ongoing caret
coordinate changes.

### Caret projection and pointer selection verified

The perspective-coordinate correction now samples four points on the scrollport
plane and inverts that projection for caret reveal, selection marks, gutters,
IME textarea positioning, and popup anchors. It does not delay input or disable
window effects. Browser verification placed the caret at line 100/column 150
while the window was opening; both its animated and settled bounds remained
inside the editor. The complete screenshot
`/private/tmp/yore-browser-caret-reveal-fixed.png` was inspected. Projective
coordinate tests include extrapolation to offscreen document text and singular
plane rejection; hidden surfaces defer projection until they acquire geometry.

Keyboard checks also exposed browser point hit-testing's inability to resolve
positions outside the viewport. The DOM adapter now resolves those points using
shaped ranges and grapheme boundaries. Real browser Home/End reached columns 1
and 211 of line 100; Page Up reached line 80, with the caret visible.

Word/line pointer selection and unit-preserving drag extension now belong to the
shared editing session. Double-click selects a word; triple-click selects a line
including its newline. Tests cover reverse dragging, CRLF, ended drags, and
multicursor replacement. DOM and Skia adapters supply click sequences; their
fallback currently uses the existing native convention of 500ms/4px, not an OS
preference query. Browser pointer clicks verified word and line selection and the
complete word-selection screenshot was inspected. The Metal fixture passed 46
assertions, including root-routed double/triple clicks; the complete native line
selection screenshot was inspected. These are synthetic native pointer samples,
not physical HID or OS IME acceptance. Lint and format gates passed after these
changes; the complete final four-gate run is still required before publishing.

### Host input constraints checkpoint

Host reconciliation now shares the typing path's single-line and maximum-length
filtering, preserves whole grapheme clusters, and maps the host's resulting
selection into the accepted text in the same history transaction. Tests cover a
CRLF-containing replacement with a family emoji, rejection of newline-only
input without deleting the existing selection, deletion, and exact undo.
Focused buffer/editing/reconciliation/collaboration tests: 27 pass, 130 assertions.
The click-sequence helper was moved into the renderer layer after the platform
import gate identified an upward runtime import; that gate now passes without
changing its rules. DOM key handling now requests shaped visual navigation only
for navigation keys, avoiding offscreen line hit-testing on every typed key.

### Paired delimiter and native journey checkpoint

Code typing now pairs brackets/quotes, wraps directional selections at multiple
cursors, tracks generated closers through edits, skips them when typed, and
removes empty pairs together. Literal syntax context suppresses automatic pairing
inside strings and comments, including unfinished tokens at the insertion point.
Paste and composition commits retain their supplied text without auto-pairing.
Enter between paired delimiters creates an indented interior line and a separate
closing line, retaining each edited line's newline convention and one atomic undo
transaction. Shared tests cover multicursors, reversed selections, marker mapping,
undo, comments/strings, CRLF, paste and preedit. Bracket *matching decorations*
remain a separate outstanding feature.

Actual browser input verified pairing, closer skipping, deletion, and the block
`{\n  Console.print("hello")\n}`. Complete screenshots
`/private/tmp/yore-browser-delimiter.png` and
`/private/tmp/yore-browser-paired-newline.png` were inspected. The native Metal
fixture passed 51 assertions including paired typing through renderer input.
The actual native Text journey passed again with SDL-queued composition events,
save-failure identity, unchanged document identity/bytes, awaited close and
fresh-process reopen. Profiles were isolated under
`~/Library/Application Support/Yore Native Test/text-editing-journeys`.
Both current edit/reopen screenshots were inspected. SDL queue ingress remains
synthetic evidence, not physical HID or OS IME candidate acceptance.

Current four gates pass: lint, format check, typecheck, and full test suite
(6515 pass, 20 conditional skips, zero failures; 88512 assertions). These results
do not establish complete editor parity or completion of the rich-text follow-on.

### Bracket matching checkpoint

The shared syntax model now produces delimiter matching/mismatch marks, excluding
strings and comments and handling nested pairs in either direction. The existing
CodeMirror default scan limit of 10,000 characters is retained (confirmed in the
pinned language package); an exhausted scan is unknown, never a false mismatch.
Both DOM and Skia draw matching accent or mismatch danger underlines without
changing document bytes, selection, history, or shaped paragraph contents.
Browser matching/mismatch screenshots and the dedicated native matching screenshot
were inspected in full. Model tests cover nested/mismatched/unterminated pairs,
literal exclusions, reverse lookup and scan exhaustion. Native Metal fixture:
52 assertions, passing.

### Active-line and caret presentation checkpoint

Shared active-line ranges cover collapsed carets, deduplicate rows, preserve CRLF
endpoints, and exclude ordinary toolkit inputs. Both renderers paint full visual
line-height backgrounds without changing text or history. Browser comparison used
`/private/tmp/pc-text-reference` at `e4fe5a3bb3b83102db1e3e2f0863e845f3310daa`
on port 8032 and the same three-line fixture on port 8031. Complete before/after
screenshots were inspected; this caught and corrected a glyph-height versus
line-height difference. The native active-line screenshot was also inspected.

A renderer-owned caret blink controller resets on editing, cancels on focus loss
and disposal, and rejects stale timer callbacks. Composition/reduced-motion mode
keep the caret steady. Remote collaborator carets do not blink with the local
caret. Browser verification recorded visible/hidden/visible phases, the same
connected caret element, zero editor child-list mutations, and unchanged text.
Blinking therefore avoids full DOM editor layout/rebuild work. Native Metal
fixture remains passing (52 assertions); its reduced-motion fixture uses steady
carets. Physical native blink/IME acceptance remains distinct from this evidence.

Latest full suite: 6519 pass, 20 conditional skips, zero failures, 88532 assertions.
Lint, formatting and the earlier typecheck passed; final gates remain required
before publication after the remaining editing work.

### Rectangular selection checkpoint

Alt-drag now selects a logical rectangle in the shared session, matching the
existing browser gesture. Primary-modifier clicks add separate carets. Rectangle
columns respect tab stops and grapheme clusters; short lines clamp at their ends
and host-measured columns beyond a line end retain the intended rectangle width.
Edits replace all ranges in one transaction, and undo restores text and ranges.
Active drag anchors and retained additive ranges map through remote edits; tests
cover an insertion above an active rectangle. Complete DOM and native rectangle
screenshots were inspected. The native Metal fixture passes 54 assertions,
including rectangle replacement and undo through root-routed pointer samples.

The pinned agent-browser CLI exposes `press`, `keyboard type`/`inserttext` and
mouse down/move/up, but no modifier hold/release operation (verified from its
help). Browser rectangle verification therefore used real driver pointer events
with a one-shot, explicitly synthetic Alt flag on pointerdown through
agent-browser eval. It did not use another browser driver. This verified the
renderer gesture path, short rows, beyond-end starting columns, typing and undo;
it is not evidence of physical modifier-key acceptance. Native pointer samples
were also explicitly synthetic.

The full suite after rectangle changes had one timing failure in the unchanged
Wren semantic-token test: cold 42.1ms versus warm 74.2ms. A focused comparison
passed on this branch (27.8ms cold / 14.5ms warm) and on the known-good reference
(25.6ms / 14.9ms). Neither the semantic implementation nor its test changed.
The original full-run failure is retained here; the focused pass alone does not
replace the full gate. The full suite is being rerun without changing budgets,
assertions or CI flags.
The unchanged full-gate rerun passed: 6522 tests, 20 conditional skips, zero
failures, 88543 assertions. Typecheck also completed successfully. This is a
successful rerun with the earlier performance failure documented, not a budget
change or proof that shared-runner timing variation has been eliminated.

### Drag autoscroll checkpoint

DOM and native selection drags now scroll while a pointer remains outside the
viewport, with bounded distance-dependent increments and no content mutation.
The selection endpoint is hit-tested at the viewport edge after each scroll.
The controller stops at document boundaries and on release, cancellation, focus
loss, composition start, disposal or an intervening local edit/navigation.
Generation checks reject stale timer callbacks. Native uses the ordinary host
invalidation path and retains the existing Metal frame ownership limits.

Actual browser pointer input verified vertical extension from line 22 to 26
without further pointer motion, stable selection after release, horizontal
extension from column 80 to 98, and stability after focus loss. The first
screenshot exposed a partially clipped release caret; final release now reveals
it, with bounds bottom 491.5 inside a viewport ending at 500. Complete original
and corrected screenshots were inspected. Native Metal tests verified continued
stationary-pointer extension, stopped selection after release, and that a late
scroll tick cannot cancel newly started composition. Native fixture passes 57
assertions; its pointer and composition samples are synthetic, not physical HID
or OS candidate-window acceptance. The native autoscroll screenshot was also
inspected in full.
All four gates pass at this checkpoint: 6523 tests pass, 20 conditional skips,
zero failures, 88551 assertions. The final typecheck completed successfully.

### Keyboard parity: deletion checkpoint

Audited the pinned prior editor's `standardKeymap` and `defaultKeymap`. Shared
Command-Backspace/Delete now deletes to the shaped visual line boundary, falling
back to logical rows when no host geometry is present. At a boundary it deletes
the adjacent grapheme, including an entire CRLF. Native verification caught that
SkParagraph can return the LF offset for a CRLF visual line end; the shared
operation normalizes that endpoint before deleting so it cannot strand CR.

Character, word, paired-delimiter, selected-range and line-boundary deletion now
use a single buffer transaction with their original selections. Undo restores
those original directional ranges and carets rather than the temporary expanded
deletion range. Shared tests cover multiple carets, shaped boundaries, CRLF,
read-only behavior and undo. Actual browser Command-Backspace/Delete and undo
verified document bytes and caret positions, and the complete screenshot at
`/private/tmp/yore-editor-line-delete.png` was inspected. Native Metal verification
uses the required UiKeyboard broker and passes 64 assertions with zero leaked
resources; these are synthetic key samples, not physical HID acceptance.

The keymap audit remains open: line movement/copying, comments, additional cursor
shortcuts, selection history, syntax navigation and focus escape still need
parity work. This checkpoint does not claim complete keyboard compatibility.
All four gates pass after this change: 6525 tests pass, 20 conditional skips,
zero failures, 88566 assertions; lint, format and typecheck completed successfully.

### Keyboard parity: vertical cursors and Escape

The shared session now implements Mod-Alt-Up/Down cursor addition and Escape
selection simplification. Cursor addition skips soft wraps to an adjacent logical
line, preserves the desired shaped x across short rows, deduplicates existing
carets, and makes the last added caret primary. Hosts report geometry only; the
shared buffer owns selection and atomic edits/undo. Escape first keeps the primary
range, then collapses a remaining nonempty range on the next press; existing
completion/signature dismissal retains priority. Read-only documents still permit
these selection operations. Logical column clamping now excludes CR in CRLF rows.

Actual browser keyboard input produced identical three-caret text edits and
Escape results on the reference revision and this branch, including wrapped
logical lines. Complete before/after screenshots were inspected. That comparison
also exposed the replacement's incorrect `pre-wrap` policy; it now uses the prior
editor's `break-spaces`, `overflow-wrap: anywhere` and `word-break: break-word`
styles, preserving spaces while allowing long words to wrap. The corrected full
screenshot is `/private/tmp/yore-cursors-wrap-aligned.png`.

Native Metal tests through UiKeyboard verified repeated additions across a short
CRLF row, atomic insertion, Escape and addition past soft wraps: 69 assertions
pass with resource count zero. Native key samples remain synthetic rather than
physical HID acceptance. Shared tests cover primary selection, undo, read-only
selection, boundary deduplication, desired x, empty lines and CRLF offsets.
All four gates pass at this checkpoint: 6528 tests pass, 20 conditional skips,
zero failures, 88585 assertions. Lint, format and typecheck completed successfully.

### Keyboard parity: line movement and copying

Alt-Up/Down moves selected logical line blocks; Shift-Alt-Up/Down copies them.
Adjacent selected rows are grouped once, even with several carets, and independent
blocks preserve directional selections and the primary caret. The shared buffer
now accepts a complete selection set atomically with edits so undo restores the
original ranges. Moves use insertion/deletion around retained selected text;
existing marker/change mapping continues through the ordinary transaction path.
Mixed LF/CRLF separators are preserved rather than normalized. A caret in a block
that cannot move at the document boundary remains selected.

Actual browser keyboard comparisons against the prior revision matched document
bytes and caret positions for moving and copying a middle line. Complete before
and after screenshots were inspected. A second comparison exposed copy-up's
selection endpoint behavior when a range ends at the following line start; the
shared implementation now matches that original insertion mapping, with a focused
regression test. Native UiKeyboard/Metal tests verify movement, copy direction and
two-step undo while retaining CRLF bytes: 75 assertions passed, resources zero.
These native samples are synthetic, not physical keyboard acceptance.

Delete-line, comment shortcuts, syntax navigation, selection history and focus
escape remain part of the open keymap audit; this checkpoint does not claim full
keyboard parity.
The first full-suite run at this checkpoint failed the unchanged Wren semantic
warm-vs-cold timing assertion (cold 35.2 ms, edited median 60.4 ms) while the other
gates were also running. The complete failure log is preserved at
`/private/tmp/yore-editing-tests-line-ops-timing-failure.log`. Lint, formatting and
typecheck passed. An unchanged full-suite rerun after typecheck completion checks
whether the failure persists; no timing budget, CI flag or assertion is relaxed.
The sequential full-suite rerun also failed the same Wren timing assertion
(cold 34.8 ms, edited median 51.6 ms; 6531 passing tests, 20 conditional skips,
one failure). Isolated identical semantic tests pass on both current and reference
checkouts (current 61.9/18.7 ms cold/edited, reference 72.8/26.1 ms). No Wren
language sources are changed on this branch. A complete reference-suite run is
being used to distinguish full-process effects from a branch regression; the full
gate is not reported green based on isolated tests.
The first full reference run was not a clean control: it lacked the pinned
`typescript-api` dependency (eight import errors) and exceeded the independent
worker boot budget (124.2 ms vs 100 ms). Its semantic test passed at 100.8/43.0 ms,
but that does not resolve the current full-suite failure. Restoring the reference
checkout's frozen-lockfile dependencies is required before relying on that
comparison. No reference source files or performance thresholds are changed.
After installing its exact frozen-lockfile dependencies, the reference full suite
passed: 6458 tests, 20 conditional skips, zero failures, 88227 assertions. Its
semantic timing was 84.2 ms cold / 42.3 ms edited. The current branch's failed
full-suite timing remains unresolved despite its isolated pass; the next step is
profiling the full-process semantic path, not relaxing or repeatedly retrying the
gate. This branch is not ready for a PR at this checkpoint.

### Semantic-token profiling checkpoint

The next unchanged full run passed (6532 tests, 20 skips), confirming the observed
warm/cold timing failure is intermittent, not proving it resolved. Bun's test
runner accepted profiling flags but produced no profile artifact. A standalone
harness of the same 2011-line workload and 100 edits produced a CPU profile and
identified duplicate tokenization (`analyzeUnit` tokenized, then `outline`
tokenized again) plus punctuation scanning through every operator for each token.

Scope analysis now passes its immutable tokens to the outline parser. Punctuation
lookup considers only multicharacter operators with the current prefix, retaining
single-character fallback and longest-match precedence. The standalone workload's
sampled time changed from 1316.2 to 1264.9 ms; punctuation-related samples fell
substantially, but the modest total reduction is not a claim of timing stability.
Both profiles and the reproduction harness are under `/private/tmp/yore-editor-cpu-profile*`
and `/private/tmp/yore-semantic-profile.ts`.

Regression checks cover an immutable token stream and operator offsets. A direct
before/after comparison across all six checked-in `.wren` files (4811 tokens)
matched ordinary tokens, trivia tokens and outlines exactly. The focused semantic
and outline suite passes 16 tests; cold/edited semantic timings were 23.4/13.4 ms.
No budgets, test assertions or CI flags changed. The full gate is run unchanged
after lint, formatting and typecheck have completed.
After the measured optimizations all four gates pass: 6533 tests, 20 conditional
skips, zero failures, 88630 assertions; semantic timings 53.5 ms cold / 24.8 ms
edited. This verifies the current gates, not elimination of timing variability.
The refreshed master epic remains open and still names #1393 as the latest merged
session milestone and #1394 as active external drag/drop work. Editing, native
physical/IME acceptance and the rich-text follow-on remain incomplete.

### Keyboard parity: deleting logical lines

Mod-Shift-K now deletes selected logical line blocks through the same shared
transaction path as move/copy. Hosts supply the hit on the next logical row so
caret placement skips soft wraps while retaining the desired x. Deletion mappings
exclude complete CRLF terminators, preserve independent selection sets and primary
caret, and collapse overlapping results through the existing buffer. Read-only
protection, final/empty/full-document deletion and atomic undo are covered.

Browser keyboard comparison against the prior revision matches middle-line text
and caret results; complete before/after screenshots were inspected. Native
UiKeyboard/Metal tests verify CRLF deletion, undo, and deletion of a wrapped
logical line: 80 assertions pass with resources zero. These native samples are
synthetic, not physical keyboard or IME acceptance. The shared line-operation suite
passes seven tests with 39 assertions.
Wrapped-line browser comparison also matches the reference: deleting the first
wrapped logical row leaves `uvwxyz` with the caret at column 5. All four gates
pass: 6536 tests, 20 conditional skips, zero failures, 88649 assertions. Wren
semantic timing was 52.4 ms cold / 19.9 ms edited; thresholds remain unchanged.

### Keyboard parity: occurrence selections and indentation bindings

Mod-D selects words at empty carets, then adds the next matching occurrence with
wraparound and whole-word filtering when the selected range is a complete word.
The original primary range remains primary. Mod-Shift-L selects literal substring
matches with the prior keymap's selection-count guard. Read-only documents permit
selection changes. Mod-D remains consumed when exhausted so it cannot fall through
to the browser's bookmark shortcut. Mod-[ / Mod-] use shared indentation; F3 and
Shift-F3 navigate search in code surfaces.

Literal matching uses NFKD compatibility normalization and original UTF-16 offsets.
The matcher uses a prefix table and query-sized offset ring, avoiding repeated
prefix rescans or a second normalized copy of the entire document. Tests compare
against the pinned prior SearchCursor for combining accents, ligatures, full-width
letters, emoji, repeated prefixes and CRLF. Word selection uses the existing
headless editor state's word policy rather than a separate identifier regex.

A semantic reveal offset lets the hosts scroll to a newly added secondary range
without changing the primary caret. Initial native geometry assertions passed,
but inspection of the complete PNG caught that a subsequent read-selection
command caused another paint to scroll back to the primary. Native reveal now
requires a relevant editing/focus change, and query commands preserve the reveal
target. The corrected complete PNG shows the selected occurrence at line 52;
repeated query/paint checks keep the primary caret offscreen without scrolling back.

Browser real-key comparisons match prior-editor multicursor replacement and
primary position; distant-match screenshots were inspected in full. Native
UiKeyboard/Metal checks pass 85 assertions, with zero resources retained. These
are synthetic native keys rather than physical HID evidence. Shared tests cover
Unicode offsets, wraparound, word filtering, primary/undo preservation, read-only
selection, all-matches selection and deduplicated indentation.
Final trusted browser-key inspection confirmed exhausted Mod-D has
`defaultPrevented=true` after dispatch. (A capture-phase microtask ran too early
to observe the target handler; the final check observes after dispatch.) All four
gates pass: 6540 tests, 20 conditional skips, zero failures, 88671 assertions.

### Keyboard parity: explicit host platform

Editing key samples can now carry `mac` or `other`; browser reports its platform
and the macOS native host advertises `mac`. The shared key interpreter handles
Control navigation/deletion aliases rather than treating Control as Command on
macOS. Control-A/E target logical line edges, B/F characters, P/N rows,
Control-Up/Down and Control-V pages; D/H delete characters, Control-Alt-H deletes
backward by word, and Control-K deletes through the logical line end. Control-O
splits a line with the caret before the new terminator; Control-T transposes
adjacent graphemes. Command remains the primary shortcut modifier on macOS;
Control remains primary on other hosts. Platform-neutral test surfaces that omit
the observation retain the existing generic modifier behavior.

The host uses the shared normalized key only to supply required shaping geometry;
editing stays in the mounted shared owner. Native and browser clipboard routing
uses the reported primary modifier, so macOS Control-V is not mistaken for paste.
The native route test uses a controlled clipboard service value and verifies zero
reads for Control-V and one for Command-V; it never reads or writes the user's
clipboard and is not OS clipboard acceptance evidence.

Real browser Control-A/F/O input matches the reference document and caret, with
complete screenshots inspected. Shared tests cover platform differences, logical
versus wrapped boundaries, CRLF deletion/split, grapheme transpose and undo.
Native UiKeyboard/Metal tests pass 93 assertions and release all resources. The
fresh-process native Text open/edit/save/failure/close/reopen journey passes after
the input changes (same inode and bytes, exact save error, awaited teardown and
natural exit). Native key samples remain synthetic/OS-queued as documented, not
physical HID or IME candidate-window acceptance.
All four gates pass at this checkpoint: 6544 tests, 20 conditional skips, zero
failures, 88688 assertions. Inspection confirms the worktree still starts before
#1393, so lifecycle integration and advertising `textInput` remain required work.

### Lifecycle integration in progress

The editing checkpoint is now rebased onto merged #1393. Native services advertise
`textInput`, and the Text journey awaits `desktop.ready` before opening files.
That real native journey passes after integration. The expanded login test
selects the entire suggested name successfully, but text delivery currently fails:
the retained login tree is visible, focused and live while its frame is inactive.
Boot panels intentionally specify `noActivate: true`; native `editingTarget()`
and `textInput()` incorrectly require frame activation instead of shared keyboard
ownership. The diagnostic assertion records the frame state. The correction must
respect the selected input lead/modal ownership, rather than changing the boot
panel's presentation or admitting input to every focused background editor.
The lifecycle suite is currently failing this new assertion; native login editing
is not yet verified. The prior four-gate result predates this integration.

The routing correction now asks the mounted shared focus scope whether each
editor owns keyboard focus. Native text delivery, IME targeting and caret painting
use that ownership instead of active-window chrome. The lifecycle suite passes
all three tests, including replacement of the selected login name and persistence
through restart. The Metal editor fixture passes 100 assertions, including a
non-activating second window receiving preedit and committed text while the
original active window's bytes remain unchanged. The complete two-window capture
was inspected after giving the test window explicit readable geometry. These are
routed input tests, not physical HID/IME acceptance. Lint, formatting and typecheck
pass. The full suite currently has one semantic timing failure (warm 45.1 ms,
cold 41.8 ms); all other tests pass (6562 passes, 24 conditional skips). This run
overlapped a native rendering fixture, so isolated performance verification is
next; no budget was changed.

Isolated semantic verification passes (cold 43.2 ms, warm 16.4 ms). A full run
without the concurrent native fixture passes all 6563 tests, with 24 conditional
skips and 88793 assertions. Thus all four gates pass after lifecycle integration;
the earlier timing failure remains recorded rather than treated as eliminated.

### Execution-line navigation

The shared editing presentation now retains a revisioned execution-line reveal
request. Both hosts consume it once, center the debugger line, and preserve
selection and history. Mapped document edits update its offset without issuing
another reveal; clearing and reassigning the execution line issues a fresh
request. An execution target also opens a containing fold. Shared tests pass
(28 tests, 148 assertions), and the native fixture passes 103 assertions with
line 60 visible while the selection remains at line 1 through subsequent reads.
Browser before/after captures against the known-good editor and the native
capture were inspected. They exposed the DOM execution background covering only
glyph height; the implementation now covers the complete line height. Horizontal
reveal was also added for sideways-scrolled viewports. Those final visual changes
still need reinspection, and the four gates are being rerun before checkpointing.

Final wide-document verification passes in both hosts: a caret at line 1, column
180 first scrolls sideways into view; setting execution line 60 centers that line
and restores its start/gutter while preserving the original selection. Complete
browser and Metal captures were inspected. The native fixture now passes 105
assertions. Lint, format and typecheck pass, and the full suite passes 6564 tests
with 24 conditional skips and 88801 assertions. The final DOM gutter adjustment
was verified in the browser after that full run; the final native horizontal
case was verified by its real Metal test. Neither changes document bytes.

### Cancellable search work in progress

Matching is extracted into `editor-search-matcher.ts`, preserving the existing
literal/regex, Unicode offsets and capture substitution rules. A module worker
uses that function, and `EditorSearchTask` supplies supersession, cancellation,
a one-second deadline, and idempotent awaited retirement. Tests use a stricter
100 ms deadline for pathological regex because Bun's regex engine finishes the
sample in roughly 750 ms. A direct timer probe confirmed the main thread keeps
ticking during that worker computation. Search worker, existing search and
editing session tests pass (33 tests, 164 assertions); typecheck passes.

This worker is not wired into the editing session yet: production search remains
synchronous until that integration is complete. Pending/results/error state and
deferred find/replace must capture exact document/query identity. Stale results
must never replace changed bytes. Widget/UI disposal currently returns void, so
the integration also needs an explicit awaited owner for native worker retirement;
discarding its Promise would violate the teardown requirement. No full gate or
browser/native UI acceptance is claimed for asynchronous search yet.

Mounted editors now use the worker path. Pending Find captures document, query
revision and selection; subsequent user input cancels that navigation intent.
Changed documents clear cached matches before replacement can use them. Hosts
show Searching while pending; browser replacement buttons are disabled until
results arrive. A revisioned reveal makes the asynchronous selection visible
without scrolling on every later read. Closing the panel cancels the worker and
pauses recomputation until reopening or another explicit search command.

Worker retirement is tracked by the owning UiEnvironment, and the shared desktop
runtime awaits it after application/window cleanup, before host shutdown. Session
disposal invalidates callbacks immediately. The native fixture explicitly awaits
the same tracker after host disposal and passes 106 assertions. In the browser,
real Find input loaded the worker through the service-worker module loader and
selected/revealed line 80; the complete capture was inspected. The full suite
passed 6570 tests with 24 conditional skips and 88818 assertions before the final
panel-close cancellation addition. Targeted cancellation/ownership tests then
passed (7 tests, 21 assertions). Lint and typecheck passed during integration;
final gate and pathological-query UI checks remain before committing this unit.

The final browser check entered `(a+)+$` through the actual Find controls on a
100-character adversarial line. A 20 ms main-thread timer continued (19 ticks
in the first 399 ms; 804 over the full 16-second observation). The panel reported
Search timed out and disabled replacement; changing the query to `a+` recovered
with one selected match. Both complete screenshots were inspected. All four
gates pass for this unit: 6571 tests, 24 conditional skips, zero failures, 88822
assertions. This establishes off-thread matching/cancellation, not large-result
serialization or rendering budgets; those remain part of the performance work.

### Diagnostic message hover

Diagnostic messages now retain mapped UTF-16 ranges independently of debugger
data tips. Hovering an affected range displays overlapping messages with severity
labels using the existing host popup projection. Editing, composition, selection,
focus loss and pointer leave dismiss stale messages. Model checks cover CRLF,
mapping through edits and overlapping diagnostics (31 tests, 166 assertions).
Browser pointer hover and the known-good tooltip were captured and inspected;
the native root pointer route verifies transformed hit-testing, the hover timer,
popup rendering and dismissal (108 assertions, complete Metal image inspected).
The four gates pass: 6572 tests, 24 conditional skips, zero failures, 88827
assertions. The known-good comparison still shows a missing diagnostic gutter
indicator, and simultaneous debugger-tip/diagnostic presentation needs a policy
that keeps both available. Those remain open parity work; this checkpoint adds
message access without claiming complete diagnostic parity.

The next diagnostic increment adds severity gutter indicators to DOM and Skia,
with line-number space accounted for separately. Hovering the gutter uses the
same retained diagnostic offsets as hovering text. A browser screenshot initially
showed no popup; hit-target instrumentation established that the text layer owns
pointer events over the visual gutter. Diagnostic hit detection now runs in that
existing pointer path, and the corrected full image shows both messages. Native
root pointer tests pass 109 assertions, including gutter hover and leave.
Diagnostic and debugger information now coexist in one popup projection; the
debugger's link retains its original expression target (model regression tested).
The full suite passed 6573 tests, 24 conditional skips and 88830 assertions before
the last DOM hit-route correction. That correction was verified through actual
browser pointer input and complete screenshot inspection; final lint, format and
typecheck pass.

### Abbreviated completion matching

Shared completion filtering now accepts identifier subsequences, prioritizing
prefixes and contiguous/word-boundary matches. Known-good browser inspection
confirms `Col` offers Color then Console; the changed renderer offers the same
list. Tests cover `Cn` → Console and `view.gBC` → getBackgroundColor while retaining
member resolution and atomic additional-import undo. The native fixture accepts
Cn as Console and undoes to Cn (109 assertions). Complete before/after browser
images exposed an undefined selected-row color variable; the corrected theme
color was captured and inspected. The full suite passes 6574 tests with 24
conditional skips and 88834 assertions; lint, format and typecheck pass for this
increment. This does not prove identical ranking for every CodeMirror fuzzy case.
Additional completion edits now retain their source ranges when a scope arrives
and map through buffer transactions. Acceptance rejects changed target bytes,
overlapping edits, and invalid source coordinates instead of clamping them onto
unrelated text. Start-of-document insertions stay before subsequently typed text.
The browser comparison exposed a reference bug: after inserting `prefix` and a
newline above `old`, accepting a completion whose additional edit replaces `old`
produced `importedfix` on the first line. The shared editor instead replaces the
moved `old` on line two, preserves CRLF, and undoes the completion and additional
edit together. Complete screenshots were inspected at
`/private/tmp/yore-completion-edits-before.png` and
`/private/tmp/yore-completion-edits-browser.png`. The Metal fixture exercises the
same mapping/undo case (111 assertions); this is synthetic input, not physical
HID or IME acceptance. Four gates pass: 6578 tests, 24 conditional skips, 88851
assertions. Zero-width edits have no target bytes to compare, and the contract
still lacks a source revision for asynchronously computed scopes; neither is
claimed as full asynchronous language-service freshness proof.

Shared keyboard handling now implements Mod-Enter (insert an indented line below
the selection without replacing selected text) and macOS Control-L / other
platforms Alt-L (select whole lines including their terminators). Adjacent line
selections merge; disjoint selections retain the primary range. Tests cover
directional selection restoration, multicursor atomic undo and read-only use.
At EOF, Enter inherits the preceding line terminator instead of inserting LF
into a CRLF document. The actual Metal fixture passes 116 assertions with these
commands, using synthetic host input. Browser keyboard input matches reference
line/caret behavior while preserving CRLF. Complete before/after screenshots
(`/private/tmp/yore-line-shortcuts-{before,after}.png`) expose a remaining visual
gap: selected newlines must extend the highlight to the viewport edge; the new
renderer currently paints only glyph/space extents. This remains an explicit
rendering task, not a claim of complete selection parity.
Lint, format and typecheck pass; the full suite passes 6581 tests with 24
conditional skips and 88874 assertions.

The selected-newline visual gap is now addressed in both renderers through a
shared rectangle helper, also used for remote selections. It extends selected
line endings to the viewport edge and unions touching styled fragments to avoid
double opacity. DOM selection rectangles use full line height. Blank-line
verification exposed Chromium returning two row rectangles for the CR in CRLF;
measured LF rectangles identify the correct row, so the helper uses LF offsets.
Complete browser captures `/private/tmp/yore-selection-paint-after.png` and
`/private/tmp/yore-selection-blank-after.png` were inspected against the earlier
reference line-selection capture. Actual Metal captures
`/private/tmp/yore-selection-paint-native.png.line-selection.png` and
`.blank-selection.png` were inspected; the native fixture passes 117 assertions.
This does not yet prove all bidi or soft-wrap selection edge behavior.
All four gates pass for this increment: 6584 tests, 24 conditional skips, 88880
assertions.

Large-document investigation measured a 2,000-line/66,889-byte Wren browser
fixture at 567 ms to settle before DOM projection changes, then 128 ms afterward
(document assignment through two animation frames). The known-good editor took
24 ms for the same fixture. These are local observations, not a passing latency
budget or performance-parity claim. DOM projection now advances through the
session's ordered, disjoint syntax ranges instead of rescanning all ranges for
every span, indexes inlay hints by offset, binary-searches source text runs for
caret ranges, and skips geometry measurements for rows without gutter content.
Navigation and typing at line 1,999 preserved the exact expected source offset.
The complete before/after captures at `/private/tmp/yore-large-editor-before.png`
and `/private/tmp/yore-large-editor-after.png` also exposed missing DOM syntax
opacity; comments now honor it. A headless shared-session sample took 60 ms to
initially project 20,000 Wren lines, so off-thread parsing and viewport-limited
rendering remain necessary, along with measurement of native large files.

The syntax worker transport is implemented as a preparatory step, not yet wired
into mounted editing sessions. A retained EditorSyntax worker owns incremental
parser state. The client permits one running parse and only the latest queued
request; superseded consumers reject immediately, stale replies cannot complete
new requests, and worker death allows the next request to start a fresh worker.
Disposal awaits termination and preserves exact local failure identity. Real Bun
worker tests compare JSON edits, HTML/Wren islands, Markdown and Wren results
with direct parsing. Controlled worker tests cover coalescing, stale replies,
failure recovery, cancellation and delayed/rejected termination. A real browser
worker loaded through the service-worker module shim parsed 20,000 Wren lines
into 60,000 syntax ranges and 40,000 literal ranges in a 51 ms observation while
a 5 ms main-thread timer ticked six times. Session integration must still reject
stale document/language results and connect retirement to the existing owner;
syntax-dependent typing must not consume an obsolete snapshot.
All four gates pass for the transport: 6588 tests, 24 conditional skips and
88898 assertions.

Mounted editing sessions now use that worker for sources larger than 16,384
UTF-16 code units when a language is selected; small sources retain immediate
parsing. The shared session accepts only the current document/language request,
invalidates decoration caches on syntax readiness, and registers worker disposal
with the existing environment retirement owner. Readiness does not mutate
document bytes, selection or undo. Tests also preserve exact readiness-callback
failure identity through awaited retirement. Native Metal verification includes
a 500-line document above the threshold (120 assertions), with the full capture
at `/private/tmp/yore-syntax-session-native.png.worker-syntax.png`. The browser
2,000-line capture at `/private/tmp/yore-syntax-session-browser.png` was inspected
against the earlier reference; no browser runtime errors were reported.

This is a partial large-file milestone. While a current parse is pending,
lexical coloring is temporarily absent and matching/automatic pairing avoid
using stale lexical knowledge. Retaining mapped presentation and recovering
immediate lexical behavior during rapid typing remain work before full parity.
Range merging, transport payloads and full-document DOM/Skia rendering still
have main-thread costs; worker parsing alone does not establish latency parity.
All four gates pass for session integration: 6593 tests, 24 conditional skips,
88918 assertions.

Pending worker parses now retain explicitly mapped syntax colors through buffer
transactions. The session supplies before/after document identity with each
mapping; a snapshot of preedit display text cannot be mistaken for committed
buffer text. Deleted/replaced ranges are dropped, and new language requests do
not reuse another language's colors. These mapped ranges are provisional paint
only: lexical decisions still wait for current parser knowledge. Tests cover
insertion, undo, whole-document replacement and parsed composition cancellation.
The native fixture checks nonempty mapped ranges synchronously before a worker
reply can arrive (125 assertions). Browser keyboard typing and its complete
capture `/private/tmp/yore-syntax-mapping-browser.png` verify the settled source,
caret and highlighting. Composition transitions can still temporarily lack
syntax while their distinct display text is parsed; immediate lexical behavior
and viewport-limited rendering remain open work.
All four gates pass: 6595 tests, 24 conditional skips, 88932 assertions.

Wren automatic pairing now reuses verified lexical boundaries and rescans at most
16,384 changed code units up to the caret while the full worker parse is pending.
It uses the existing Wren lexer, including two-character boundary lookahead,
and returns unknown outside its verified identity/bound. Comparison against full
lexical classification covers insertion/deletion of quotes, slashes, escapes,
newlines and ordinary text across strings and comments. That comparison exposed
and fixed the shared lexer's failure to recognize an unterminated string ending
in a backslash. Immediate session tests prove rapid code typing pairs delimiters,
while strings/comments do not, with atomic undo. The native fixture verifies
pairing before a worker reply (128 assertions); browser typing produced `call()`
with the caret inside it, captured and inspected at
`/private/tmp/yore-lexical-prefix-browser.png`. Pending decisions for other
languages, edits beyond the bounded Wren rescan, and bracket highlighting still
await worker knowledge; those cases remain open rather than assumed equivalent.
All four gates pass: 6598 tests, 24 conditional skips, 115260 assertions.

Unwrapped DOM documents without folds/inlay labels now project syntax spans and
gutter rows only for visible lines plus 20 lines of overscan on each side. Plain
offscreen text remains in the layout, preserving source offsets and scroll
extent; this is bounded span/gutter projection, not full text virtualization.
Wrapped, folded, inlay-bearing and bare-CR documents retain the full projection
until their geometry is separately handled. A cached line index preserves CRLF
offsets. The 2,000-line fixture has 244 spans at the top and 371 around line 1,000,
with an unchanged 39,024 px scroll height. Its middle capture
`/private/tmp/yore-viewport-middle.png` was inspected for aligned syntax and line
numbers. Navigation/editing at line 1,999 matches the reference bytes and caret;
complete aligned captures `/private/tmp/yore-viewport-end-{before,after}.png`
were inspected. Native paragraph virtualization and remaining main-thread
text-layout/selection costs are still open.
All four gates pass: 6600 tests, 24 conditional skips, 115270 assertions.

Native repeated layout now retains projected syntax ranges until either syntax
or the document-to-presentation offset map changes. It resolves distinct theme
colors instead of every range's color on each pointer sample, and the shape key
uses that projection revision instead of serializing the whole document and
range array. Both foreground and background colors invalidate the shape; a
background-only palette regression is covered by the actual Metal fixture.
For 20 unchanged hover samples on the 500-line fixture, color lookups fell from
20,000 to 40; observed elapsed time fell from 26.4 ms to 1.6 ms. These timings
are measurements, not a replacement for the unchanged test budgets. Native
validation passes 130 assertions. The complete worker-syntax capture matches
the earlier native fixture (caret, gutter, active row, input and syntax colors).
This does not virtualize native paragraphs or remove first-shape costs.
Lint, format and typecheck pass. The first full-suite run failed the existing
Wren warm-versus-cold timing assertion (33.5 ms warm versus 30.3 ms cold).
Its isolated recheck passed (9.8 ms versus 20.5 ms), and the full-suite recheck
passed 6600 tests with 24 conditional skips and 115270 assertions. No budget,
test condition or semantic-token implementation was changed for these reruns.

Focus-escape integration found and fixed three gaps. A Tab reserved for editing
now reaches the renderer's key default instead of stopping in the shared focus
broker; native has no later DOM listener to execute that input. Ordinary Input
and TextArea widgets now declare shared focus stops, so native traversal can
reach them. Finally the DOM editor honors a canceled key event: previously
Escape–Shift-Tab traversed to the Input but also dedented the document through
the old event target. Focus ownership remains in the existing widget kernel.

The Metal fixture exercises Tab indentation/undo, Escape–Shift-Tab, typing into
the preceding Input without changing editor bytes, and Tab back to the editor.
It passes 136 assertions; this is synthetic broker input on actual Metal, not
physical HID acceptance. Kernel tests also require exactly one renderer-default
delivery per reserved Tab/Shift-Tab. Actual agent-browser keyboard input matches
the known-good revision: the document remains `  one\ntwo` and the Input becomes
`beforetab destination`. Complete captures `/private/tmp/yore-focus-{before,after}.png`
and `/private/tmp/yore-focus-escape.png.focus.png` were inspected. Lint, format,
typecheck and the full suite pass (6600 tests, 24 conditional skips, 115271
assertions). Persistent Tab-focus toggling and other remaining keymap commands
are still open; Escape-then-Tab now has host integration evidence.

Comment shortcuts now execute as shared buffer transactions: Mod-/ toggles
comments by line, and Shift-Alt-A toggles a selected block. Wren supports `//`
and `/* */`; HTML/Markdown use `<!-- -->`, embedded JavaScript uses slash
comments, and embedded CSS uses block comments. JSON/plain text have no comment
syntax. Language regions travel in the retained syntax-worker snapshot, so
native needs no separate parser or language rules. Large mixed-language comment
commands now wait for current syntax as described below. Wren needs no
nested-language lookup.

Tests cover multiple and reverse selections, common indentation, blank lines,
duplicate block selections, empty comments, read-only input, region boundaries,
worker snapshot restoration and exact CRLF undo. A selection ending at the next
line start never inserts between CR and LF. Line-comment insertion explicitly
maps the caret after the new prefix, matching the reference's column 4 for
`// const x=1`. An argument spread over all selected lines was removed to avoid
engine argument-count limits; selection mapping uses binary lookup over the
sorted prefix edits.

Browser keyboard verification produced the same HTML comment text and embedded
JavaScript caret as the known-good revision. The replacement retains CRLF where
the reference normalizes it. Complete before/after captures
`/private/tmp/yore-comments-{before,after}.png` and
`/private/tmp/yore-comments-line-{before,after}.png` were inspected, as was the
actual Metal capture `/private/tmp/yore-comments-native.png.comments.png`.
Native validation passes 138 assertions using synthetic broker keys, not
physical HID input. The broader structural-keymap and pending-parse work remain
open.
All four gates pass: 6608 tests, 24 conditional skips, 115312 assertions. One
earlier full run hit the unchanged Wren warm-versus-cold assertion (28.3 ms
versus 26.1 ms); the isolated recheck passed (11.9 ms versus 21.5 ms), followed
by the passing full recheck. No timing budget or skip condition was changed.

Comment commands received during a large mixed-language parse now queue within
the mounted editing session. Each command waits for the current document's
syntax, applies through the same buffer transaction, and retains its own undo
step. The queue records document bytes, semantic revision and language; new
typing, selection, composition, remote edits, replacement, focus loss,
read-only/capability changes and collaboration ownership changes invalidate it.
Disposal clears it and awaits the existing syntax-worker retirement. Read-only
application queries, hover and copy preserve it. The native integration trace
caught an initial cancellation by `getValue()`; preserving those queries is
covered in both model and native tests. Queue/cancel/ready diagnostics remain
behind `yore.editor.inputDebug` and report state metadata without document text.

Native testing verifies the initial unchanged document, eventual app change
callback, caret column 4 and exact undo after a queued comment, with 144
assertions passing. Browser testing dispatches a synthetic DOM key in the same
task as a 1,200-line document load (to exercise pending syntax deterministically),
then verifies the eventual bytes/caret and uses agent-browser Cmd-Z to restore
the exact source. This is synthetic dispatch evidence, not physical HID/IME
acceptance. Complete captures `/private/tmp/yore-pending-comments-{reference,browser}.png`
and `/private/tmp/yore-pending-comments.png.pending-comment.png` were inspected.
All four gates pass: 6611 tests, 24 conditional skips, 115347 assertions.

Native editor shaping now retains blocks of at most 128 logical lines, splitting
only at newline boundaries. Each block retains its exact shaped width/height;
caret lookup and hit testing translate through block offsets, and painting skips
blocks outside the viewport. Text/style-identical blocks share retained shapes.
An edit reuses unchanged blocks, while font, width and palette changes invalidate
their cache context. Failed replacement releases newly allocated shapes and
keeps the prior layout; disposal releases each distinct shape once and rejects
subsequent geometry/update use.

CanvasKit comparisons against one monolithic paragraph cover every logical
line's start/end caret and hit geometry across 270 lines, wrapped and unwrapped,
including empty lines, block boundaries and a trailing newline. Styled selection
rectangles spanning a block boundary also match the monolithic layout. Cache tests
cover one-block edits, viewport-only draw calls and exact shaping-failure identity.
The actual Metal editor suite passes 148 assertions. Editing line 499 shapes
5,916 UTF-16 units of a 26,000-unit source; its observed edit-plus-frame time is
18.1 ms. The unchanged hover sample remains 40 color lookups (about 1.7 ms).
The palette test now expects four distinct block allocations instead of one
whole-document allocation; no performance or frame-ownership budget changed.
Complete native worker-syntax before/after captures and
`/private/tmp/yore-paragraph-blocks.png.last-block-edit.png` were inspected for
syntax, gutter, caret and bottom-of-document editing. This is synthetic native
input evidence. Initial full-document shaping, single extremely long lines,
offset projection and large selection geometry remain performance work; this
does not claim full text virtualization.
All four gates pass: 6614 tests, 24 conditional skips, 119796 assertions.

An alignment audit found that independently shaped blocks cannot preserve a
centered paragraph's shared intrinsic width (the failing comparison placed a
caret at x=0 instead of x=76). Non-left alignment and enlarged inline runs now
retain a single Skia paragraph; their geometry depends on paragraph-wide width
or strut policy. The native painter also now carries authored text alignment
to the editor. For short unwrapped text, aligned editing layout uses at least
the available width, matching the browser's centered field behavior instead of
centering against only the text's own advance.

Geometry comparisons now cover left/center/right alignment, wrapped and
unwrapped, and short-text alignment/hit testing. The native fixture verifies
that a centered 300-line document uses its full paragraph and preserves bytes;
150 assertions pass. The complete native capture
`/private/tmp/yore-paragraph-alignment.png.centered.png` and known-good browser
capture `/private/tmp/yore-paragraph-alignment-browser-reference.png` were
inspected. Default left-aligned editing keeps block reuse. This does not claim
complete typography inheritance or full initial-layout virtualization.
All four gates pass: 6615 tests, 24 conditional skips, 128669 assertions.

### File acquisition failure safety

Text now acquires file content before mounting a new editor window. Storage
stat/read errors propagate with their original identity; they no longer become
an empty, saveable document. Missing read-only files report ENOENT, and parent
folder creation only tolerates the helper's existing EEXIST/EISDIR cases.
Reopening an existing inode retains its current buffer without another content
read. Revert also propagates read failure before replacing the current buffer.

The fresh-process native journey injects stat and read failures, verifies no Text
window was published and original bytes survive, then retries successfully.
It also reopens the edited inode while content reads fail, verifies the unsaved
buffer survives, and retains the save-failure/close/reopen checks. The journey
passes using SDL-queued composition and synthetic input; this is not physical
HID or IME acceptance. All four repository gates pass (6615 tests, 24 conditional
skips, 128669 assertions). Native-only journeys are run separately with the
verified FFI library and isolated profile.

### Matching-bracket keyboard navigation

Shift+Mod+backslash now moves each local caret to the matching bracket, with
the old editor's adjacent-bracket precedence and before/after edge behavior.
It works read-only, preserves document bytes and creates no edit history.
Literal/comment brackets and mismatches do not cause a jump. Matching retains
the existing 10,000-character limit; commands while syntax is pending remain
an open parity item alongside parent-syntax selection and syntax navigation.

The actual browser shortcut matches the known-good editor at line 3, column 2
for a nested CRLF fixture. Complete captures at
`/private/tmp/yore-bracket-{before,after}.png` were inspected with matching
alignment and line-number settings. The native Metal fixture passes 153
assertions including forward/backward jumps. Its complete capture at
`/private/tmp/yore-bracket-native.png.bracket-jump.png` shows the destination
caret and matching marks; it also exposes retained vertical scroll clipping
the first line after replacement, which needs a separate scroll-clamp fix.
Native input here is synthetic, not physical HID evidence.

The retained-scroll issue is now fixed: native editing clamps both offsets to
the current shaped content and viewport after reveal, including document
replacement, folding and resize. Horizontal limits include gutter width and
caret space. The regression first failed with the line-3 caret 19.59375 pixels
too high. Native coverage now verifies that exact position, horizontal scroll
after long-to-short replacement, and vertical scroll after enlarging the window;
156 assertions pass. The complete corrected capture
`/private/tmp/yore-scroll-after.png.bracket-jump.png` was inspected against the
earlier native capture and browser reference: all three lines and their gutter
numbers are now visible, with the destination caret after the closing brace.

### Persistent Tab focus mode

Shift+Alt+M on macOS and Ctrl+M elsewhere now toggle session-local Tab focus
mode. Shared focus routing reads the session policy; it does not mutate the
widget's authored `tabKey`. The mode survives blur and document replacement,
works read-only, and toggles back to indentation. Escape-then-Tab remains the
one-shot escape route. Model and mounted-kernel tests cover the policy; the
native broker fixture passes 159 assertions including repeated traversal and
return to indentation. These are synthetic native inputs.

Actual pinned-browser key input matches the old editor's toggle and resulting
document (`  one\ntwo`). Complete before/after images at
`/private/tmp/yore-tab-mode-{before,after}.png` were inspected. Comparison exposed
two further parity gaps: Tab focus selects an Input's value in the old browser
but leaves an end caret in the replacement; indentation at column 1 leaves the
new caret at column 1 instead of the old editor's column 3. Both remain to fix.
All four gates pass: 6619 tests, 24 conditional skips, 128720 assertions.

Indentation now explicitly maps selection endpoints after newly inserted line
prefixes. Column-1 carets advance to column 3, including multiple carets and
backward ranges; undo/redo restores the exact directional selections. Real
browser Tab followed by typing `X` now matches the reference caret and text
placement (`  Xone`), while the replacement preserves the original CRLF bytes
that the old editor normalizes. Complete
`/private/tmp/yore-indent-caret-{before,after}.png` captures were inspected.
The native broker fixture verifies the same typing position (161 assertions).
Input selection on Tab focus remains the next identified parity gap.

Tab traversal now selects the value of a single-line Input after confirmed
focus. The shared root checks the same node attachment and current focus owner
before applying selection; rejected, detached and stale focus targets receive
no selection command. Pointer and programmatic focus retain their existing
policy. Mounted tests cover synchronous/delayed confirmation, rejection and
detachment. Native coverage verifies whole-value replacement for Escape-Tab
and repeated persistent-mode traversal (162 assertions).

Browser comparison confirmed a distinction in the old implementation: its
persistent Tab-focus mode used native traversal and selected the value, while
Escape-Tab used shared traversal and left an end caret. Shared traversal now
selects consistently for both keyboard routes. The same persistent-mode journey
matches the reference exactly: selection 0..9 for `suggested`, then typing
replaces the entire value. Complete captures
`/private/tmp/yore-tab-select-{before,after}.png` were inspected.

### Completion snapshot source admission

Completion scopes can now carry `sourceDocument`, the exact text used to
calculate positional auxiliary edits. Wren supplies it from the queried unit.
When a new scope arrives against different text, options with `additionalEdits`
are excluded; ordinary vocabulary remains available. Once admitted, edits still
map through later typing, so the source stamp does not disable a valid scope
after every keystroke. Static caller scopes retain their existing behavior when
no source stamp is supplied.

Model tests cover stale arrival, ordinary vocabulary, fresh replacement and
typing after admission. The native fixture checks mapped admission and rejection
of a later stale scope (164 assertions). In the actual browser the reference
offers and accepts the stale import edit; the replacement offers no such option,
then accepts the name and import after a fresh scope arrives. Complete captures
`/private/tmp/yore-completion-source-{before,after}.png` were inspected. All four
gates pass: 6622 tests, 24 conditional skips, 128739 assertions. This is source
admission for the current snapshot API, not a claim that cancellation/request
identity for a future asynchronous completion provider is implemented.

### Parent syntax selection

Mod+I now expands each selection through the accepted syntax hierarchy. Parsed
node ranges and parent/child indices travel with the existing syntax snapshot;
the host walks that hierarchy using binary child lookup rather than reparsing
or scanning all nodes for every command. Expansion preserves the old editor's
backward selection direction, merges overlapping local selections through the
shared buffer, works read-only, and adds no edit history. Languages without a
structural parse retain their selection. Pending-parse command retention remains
open, as it does for matching-bracket navigation.

JSON model tests cover repeated expansion, direction and full-document limits.
A real worker test transfers a 5,000-object document and expands its accepted
nodes after readiness. Browser Command+I matches the reference's value and array
ranges; complete `/private/tmp/yore-parent-{before,after}.png` and
`/private/tmp/yore-parent-native.png.parent-selection.png` captures were
inspected. The native fixture passes 166 assertions (synthetic input).

Pending syntax commands now share one ordered queue for comments, parent
selection and matching-bracket navigation. The queue retains exact document,
semantic revision and language identity; intervening editing/selection/focus
intent cancels it. Read-only sessions retain navigation but never delayed edits.
Readiness runs commands in order and waits again if an earlier edit requires
another parse. The asynchronous reveal revision now covers syntax commands as
well as search, so hosts observing readiness through a read still reveal the
new caret. Debug output uses `[editor/syntax-command]` under the existing
`yore.editor.inputDebug` flag.

Real worker tests cover ordered repeated expansion, read-only bracket navigation,
and cancellation by selection, typing and blur, alongside existing comment
cancellation/lifecycle tests. Native coverage passes 168 assertions. The browser
probe queues two synthetic DOM keys in the same task as loading 5,000 JSON
objects: selection remains at column 7 initially, then expands to columns 3..8
after worker readiness. The complete
`/private/tmp/yore-pending-navigation-after.png` capture was inspected. This is
synthetic timing evidence, not physical HID acceptance. All four gates pass:
6627 tests, 24 conditional skips, 128780 assertions.

### Open-document rename and move journey

The actual native Text/VFS journey now renames an edited `.txt` file to `.wren`,
verifies the live title and language update, moves it into a folder, renames that
parent folder, and resolves the final path through shared document policy. Each
step preserves the inode. Opening the moved path reuses the existing window and
retains its unsaved buffer; awaited quit saves the edit, and a fresh native
process reopens the final path with exact CRLF/tab bytes and the same identity.
The earlier read/stat/save failure checks remain in that journey.

The expanded journey passes with real profile storage and SDL-queued text and
composition. It is not physical HID/IME or menu-click acceptance. Complete
`/private/tmp/yore-text-rename-final.{edit,reopen}.png` captures were inspected:
document text, title, status bar, window chrome and desktop are visible. Capture
waits for the existing window presentation transition; an earlier mid-transition
image was rejected as visual evidence. Duplicate, recents, draft/promotion and
dialog flows remain open acceptance work.


### Native draft persistence across processes

`scripts/native/text-drafts.test.ts` launches three fresh native desktop processes
in one isolated profile. Ordinary Text launch creates a draft; shared native input
writes CRLF/tab content and leaves synthetic preedit provisional. Awaited desktop
shutdown is followed by ordinary Text launch restoring the same draft inode and
exact committed bytes, with the shared document edited policy restored. Moving
the draft through the shared VFS into Documents retains its identity and clears
that policy. Awaited window close and a third process reopen preserve the bytes.
Every process reports zero remaining native resources.

This is actual Skia/Metal application/storage evidence with synthetic text input,
not physical HID/IME acceptance. Promotion is deliberately exercised through VFS;
it does not prove titlebar/menu naming. Native `begin-title-edit` is still rejected
by the frame renderer and needs implementation through the shared editing model.
Native version-session support also remains explicitly ENOTSUP. The test is
conditionally skipped unless both the FFI library and GPU test opt-in are supplied.


### Shared inline title Input

`Window.beginTitleEdit` now resolves its retained title label and mounts an
ordinary toolkit Input. Enter commits, Escape cancels, unchanged blur cancels,
and composing Enter remains owned by composition. Replacement and disposal cancel
once. Window title changes also update retained label content, so adding the
Input cannot reintroduce the stale initial caption. The label retains measured
geometry while its absolute Input is mounted and restores authored dimensions
on retirement.

The native draft test now invokes the real document title-press handler with a
synthetic semantic double press, types the filename, and commits through the
shared keyboard dispatcher. This promotes through the existing document flow;
identity, bytes, close and fresh-process reopen pass. The complete native capture
`/private/tmp/yore-title-edit-native.png` shows the visible scrolling title field.
Native pointer double-click acceptance remains open: generic Skia presses still
report one click. No physical HID/IME acceptance is claimed.

Pinned agent-browser typing and Enter committed the same name on the changed
browser. Complete before/after images were inspected at
`/private/tmp/yore-title-browser-{before,after}.png`. The reference contenteditable
flow inserted before its initial caption despite the select-all key; the new
Input initially selects the name and scrolls longer input within its measured
field. These are behavioral observations, not a pixel-identical comparison.
The previous paragraph's renderer-owned `begin-title-edit` limitation is bypassed
by the shared public Window API; obsolete renderer command retirement remains.
Unit/window tests and all four gates pass; full suite: 6628 pass, 24 conditional
skips, zero failures. The separate native three-process journey passes.


### Native title double-click delivery

Generic native presses now carry a consecutive click count for the same semantic
press owner and pointer within 500 ms and four pixels. Cancellation, movement
away, a different target/pointer, keyboard activation, attachment retirement and
exceptional stream cancellation break that sequence. Painted descendants do not
break the owner identity: a nested-child regression test covers the label/pill
case discovered by tracing the actual Text title.

The native draft journey now sends two pointer down/up pairs through the retained
native input root, letting hit testing and press delivery open the title Input.
It then names the draft through ordinary text input and shared keyboard Enter,
checks promotion identity/bytes, closes, and reopens in a fresh process. This
passes with zero native resources after each process. The complete capture
`/private/tmp/yore-title-pointer-native.png` was inspected; the visible title field,
unchanged document, status bar, window chrome and desktop are present. Inputs are
synthetic native pointer samples, not SDL-queued or physical HID acceptance.
`YORE_TEXT_DRAFT_DEBUG=1` enables shared title debug logging and per-click target/
sequence diagnostics in this journey. File-transfer sections were not changed.


### Draft confirmation and awaited native close

The native three-process draft journey now also opens the real Close Draft sheet,
asserts its message and both buttons, and clicks Cancel through native pointer
input. The same restored draft remains mounted with the same inode and exact
bytes. After the saved-document reopen, a separate edited draft is deleted through
the real confirmation sheet; its file disappears, its Window is disposed before
the awaited native close returns, and the previously saved document is unchanged.

This exposed a shared document-close bug: the action called `destroyWindowGroup`,
which scheduled a separate animated teardown and returned while the editor was
still mounted. After deleting the draft, the action now returns
`continue-default`, leaving teardown with the close operation that already owns
its authorization. The existing before-close persistence hook remains awaited.

Complete native Cancel/Delete captures at
`/private/tmp/yore-draft-close.png.{Cancel,Delete}.png` were inspected. Pinned
agent-browser verifies Cancel returns false with the browser Window mounted and
Delete returns true with the Window ultimately disposed. Full captures
`/private/tmp/yore-close-browser-{before,after}.png` match the known-good dialog
layout, message, buttons, owner dimming and surrounding desktop. Native inputs
remain synthetic pointer/text input, not physical HID/IME acceptance. All four
gates pass; the full suite reports 6629 passes, 24 conditional skips, zero
failures, alongside the separate native journey pass.


### Duplicate includes the latest editor contents

The shared Duplicate action now awaits the existing document editor flush hook
before resolving its current path and copying. The native journey reproduced the
old bug: an edit immediately followed by Duplicate copied only the previous
saved bytes. Its fourth fresh process now verifies the new draft's distinct inode,
exact CRLF/tab bytes including the latest edit, live copied editor contents, and
unchanged source identity. Injecting a flush failure propagates the same error
object and leaves the draft directory and app window count unchanged.

Pinned agent-browser runs the same-task edit and actual document-menu command on
both revisions: the reference copy contains only `Saved baseline`, while this
branch's copy also contains `Latest unsaved edit`. Full before/after screenshots
at `/private/tmp/yore-duplicate-browser-{before,after}.png` were inspected, including
both windows, document contents, status, chrome and desktop. The settled native
capture `/private/tmp/yore-duplicate.png.duplicate.png` was also inspected; its first
capture was rejected because the opening transition was still visible. The extra
capture delay affects optional visual evidence only, not the duplicate command or
its byte/identity assertions. Native input is synthetic; browser insertion uses
the public editor command in the same task to beat the debounce deterministically.


### Open picker completion and Recents reuse

The native journey now has a fifth phase covering the real Open Text file picker.
It writes an isolated fixture into the draft directory, invokes the document-menu
Open action, finds the rendered file label, and double-clicks it through native
pointer hit testing. The selected document must be mounted with the exact bytes
when the action finishes. This reproduced a missing await in `doOpen`: the menu
action previously returned while Text was still opening the selected path. It
now awaits `documentCfg.open`, preserving completion and rejection ownership.

The opened draft's Recents menu then selects the already-open saved source while
that editor contains a pending edit. It reuses the exact source Window and retains
the unsaved buffer; Undo restores the baseline before awaited application quit.
The five-process journey also retains all prior draft restoration, title promotion,
Cancel/Delete, Duplicate and exact-failure assertions, with zero native resources
at process retirement. Native pointer/text inputs are synthetic.

The full native picker capture `/private/tmp/yore-open.png.open.png` was inspected:
locations tree, navigation/path bar, view controls, file tile, disabled Open before
selection, Cancel, chrome, modal dimming and underlying desktop are present.
Pinned agent-browser also selects the accessible `Picker target.txt` grid cell
and clicks Open. The command's completion observes the selected Window and its
editor contains `Picked document\n`. Complete changed/reference captures at
`/private/tmp/yore-open-browser-{after,before}.png` preserve the picker layout;
fixture draft counts differ between the isolated browser profiles. All four
gates pass, with 6629 tests passing and 24 conditional skips in the full suite.

### Shared syntax-aware horizontal navigation

Control+Left/Right on macOS and Alt+Left/Right on other hosts now traverse the
shared syntax hierarchy; Shift retains each range's anchor. The commands use the
existing ordered pending-parser queue, including read-only execution, rather than
falling through to word movement. Token separators are skipped and matched bracket
constructs are traversed as units. HTML tag-edge metadata travels with the plain
worker snapshot so tag delimiters also form navigation units without importing a
browser editor. Existing vendor files are unchanged.

An exhaustive local comparison at every caret offset in JSON, HTML (including
self-closing and unfinished tags), and Markdown fixtures matches the existing
vendored browser command. Committed tests cover every JSON offset in both
directions, snapshot transport, HTML tag pairs, multiple selections, both platform
bindings, read-only behavior, and ordered execution after a real worker parse.
Wren-specific structural navigation and bidi-direction parity remain unverified.

The actual native fixture passes 170 assertions, including crossing the JSON
array and selecting backward over it. Pinned agent-browser reproduces column
6→11 and Shift selection of `[1,2]` on both revisions. The first reference attempt
used a zero-height editor and lacked focus; that attempt was rejected, then both
fixtures were given the same visible geometry before comparison. Complete native
`/private/tmp/yore-syntax-arrow.png.syntax-move.png` and browser
`/private/tmp/yore-syntax-arrow-browser-{before,after}.png` captures were inspected.
Native input is synthetic, not physical keyboard acceptance. All four gates pass;
full suite: 6633 passed, 24 conditional skips, zero failures.

### Wren syntax token navigation

The Wren syntax snapshot now includes a flat hierarchy derived from the existing
shared lexical ranges. The previous browser StreamLanguage exposes classified
tokens this way; unclassified identifiers and punctuation are gaps. Without these
nodes the new shared syntax commands incorrectly jumped to document edges. No
second tokenizer or vendor changes were introduced, and the lexer continues to
own its existing multiline string/comment semantics.

A committed every-offset comparison fixture matches the previous Wren navigation
commands in both directions, including gaps, and verifies snapshot transport and
parent-token selection. Pinned agent-browser confirms columns 1→4→15 and backward
selection of the numeric token on both revisions. Complete captures
`/private/tmp/yore-wren-arrow-browser-{before,after}.png` and native
`/private/tmp/yore-wren-arrow.png.wren-syntax-move.png` were inspected. The native
fixture passes 173 assertions, with synthetic input and exact resource retirement.
All four gates pass; full suite: 6634 passes, 24 conditional skips, zero failures.
Bidi navigation and broader lexical corner-case parity remain separate acceptance
work; this supersedes the previous blanket lack of Wren navigation evidence.

### Indexed selection positions

Session line/column commands now resolve through the persistent text buffer's
line tree rather than splitting the entire document for each caret read or
movement. Raw UTF-16 positions still count CR bytes; command endpoints exclude
the CR in CRLF while preserving a standalone terminal CR. The same index follows
local edits, undo/redo and remote transactions.

Line marker updates no longer rebuild every line start when authored marker
fields are unchanged or empty. A local probe reading the selection 500 times
near the end of 50,000 CRLF lines measured 1,080 ms before these changes, 612 ms
with indexed positions alone, and 40 ms after removing the marker scan. This is
a session-only measurement, not a rendering or startup performance claim.

Focused tests pass (42 tests, 223 assertions). All four gates pass; the full
suite reports 6,636 passes, 24 conditional skips and zero failures. The actual
Metal editor journey separately passes 173 assertions with zero leaked resources
(`/private/tmp/yore-indexed-native.log`). It uses synthetic input, not physical
HID/IME acceptance. No new browser visual acceptance is claimed for this internal
increment; full-document projection and initial shaping remain open work.

### Native visible gutter processing

The native editor retains logical line starts alongside its existing display
projection. It searches shaped vertical positions to find the viewport, then
shares the visible rows between line numbers and gutter controls. Document line
numbers survive wrapping, CRLF and collapsed folds; the gutter width still uses
the full logical line count. Caret-only frames no longer split the entire source
or request geometry for every offscreen line.

The Metal journey captures the viewport around line 499 of a 500-line CRLF
fixture. It asserts that line 499 is drawn, line 1 is absent, and the captured
frame needs fewer than 150 paragraph caret lookups. The committed renderer used
1,013 lookups and fails that regression check; the changed renderer passes all
177 assertions. Before/after captures are byte-identical (SHA-256
`fdde69c87a5154f4d073ee1bc462f9e621c4ccbd196cdf7d560d237efea09600`) and were inspected
in full. Captures are `/private/tmp/yore-visible-gutter-before.png.visible-gutter.png`
and `/private/tmp/yore-visible-gutter.png.visible-gutter.png`. This is actual GPU
rendering with synthetic input; it does not establish physical HID/IME acceptance
or initial-document virtualization. Browser rendering is unchanged by this
native-only increment.

All four gates pass for this increment: full suite 6,636 passes, 24 conditional
skips, zero failures (`/private/tmp/yore-visible-gutter-full.log`).

### Native selection geometry follows the viewport

Selection rectangles are now resolved lazily after caret reveal establishes the
scroll position. Hit tests do not construct unused selection geometry. Local
and remote selection paint, search matches and composition ranges use the
intersecting paragraph blocks; selected newline extensions use the corresponding
original-document interval. Whole blocks retain wrapped-line geometry and exact
separator coverage. This bounds repeated selection work, not initial shaping or
the cost of a giant single paragraph.

The native 500-line select-all capture previously required 1,032 paragraph caret
lookups. The new regression requires fewer than 250 and limits queried ranges to
less than half this fixture; hover requires zero selection-range queries. Actual
Metal verification passes 181 assertions, including existing selection, fold,
composition and teardown journeys. The before/after complete images are identical
(SHA-256 `410b0c572c54517e653e4662372302e260691d2b3d026604c06773c2a47d2373`):
`/private/tmp/yore-viewport-selection-before.png.large-selection.png` and
`/private/tmp/yore-viewport-selection.png.large-selection.png`. Both were inspected;
this remains synthetic input, not physical HID/IME acceptance. Browser projection
is unchanged. Focused paragraph/selection tests pass six tests and 28 assertions.
All four gates pass: full suite 6,637 passes, 24 conditional skips, zero failures
(`/private/tmp/yore-viewport-selection-full.log`).

### Browser completion accessibility relationships

The shared browser textarea already exposes document text and its read-only
state. It now advertises list autocomplete when completion scope is configured,
references the open listbox through `aria-controls`, and tracks the keyboard
selection with `aria-activedescendant`. Popup/option IDs are unique to the mounted
editor. Closing or accepting completion removes the references. Visible signature
help is linked through `aria-describedby`; removing help removes that reference.
This uses the textbox focus relationship specified in
[WAI-ARIA](https://www.w3.org/TR/wai-aria-1.3/#aria-activedescendant), without
reclassifying a multiline code field as a single-value combobox.

Pinned agent-browser verified the actual focused textarea, the target nodes in
its shadow root, Down changing Console to Control, Enter inserting Control,
Escape/acceptance cleanup, and signature description creation/removal. Complete
captures `/private/tmp/yore-accessible-completion-{before,after}.png` were
inspected against the known-good browser revision. Both show options and their
documentation; their pre-existing popup layouts differ. This establishes DOM
relationships and keyboard behavior, not VoiceOver/NVDA spoken-output acceptance.
Native accessibility/text-service exposure remains open.
The generic signature tooltip label was removed so it cannot override the
signature content in the accessible description. A fresh browser accessibility
snapshot reports `tooltip "call(value) Receives a value."`; the complete
`/private/tmp/yore-accessible-signature-after.png` capture was inspected.
Lint, format and typecheck pass. The first final full-suite run hit the existing
Wren all-module worker boot budget (132 ms versus 100 ms), with all other tests
passing. Isolated bindings tests pass (130 tests); all-module worker boot measured
61 ms. No budget or assertion was changed. The original failed run is retained at
`/private/tmp/yore-editor-a11y-full.log`.
The full rerun passes: 6,637 tests, 24 conditional skips, zero failures
(`/private/tmp/yore-editor-a11y-full-rerun.log`). All four gates are green.

### Native collaboration transport audit

Re-read the current master epic #1264 after file transfer #1396 merged; it remains
open. Text's share entry still joins through the shared YoreLink/YoreNet path.
YoreNet uses the existing vendored Trystero WebRTC transport and the platform
`probeWebRtcConnectivity` implementation constructs `RTCPeerConnection`.

An actual Bun 1.4.2 probe in this native environment reports
`typeof RTCPeerConnection === "undefined"` and returns
`{ok:false,reason:"rtcpc-construct-failed",candidates:[]}`. No room or relay was
joined for this check. The native host currently installs no WebRTC adapter.
Consequently, real browser/native network collaboration is unavailable through
the current transport, rather than merely missing a visual test. Native support
requires a real host WebRTC service compatible with the shared transport; a
second editor, mock room or unrelated socket protocol would not satisfy it.
The existing Yjs convergence/awareness/history tests remain model evidence only.
YoreNet currently collapses this unavailable-service case into its generic
WebRTC/UDP-blocked connection failure; that diagnostic is not proof of a network
firewall. This transport dependency remains open alongside native accessibility
and physical IME acceptance. No vendor or transport code was changed by this audit.

### Retired browser view implementation removed

The unused 1,940-line browser CodeMirror view and its 22-line collaboration
extension adapter were removed after an import audit found no live callers.
Their helper tests now exercise the shared completion, fold and line-marker
implementations; hover-expression tests import the existing pure expression
module directly. Empty-prefix helper variants were consolidated into one shared
completion behavior test. Focused validation passes 19 tests and 96 assertions.
Existing vendor files and historical inventory snapshots are unchanged. The
shared Yjs binding remains the only mounted editor collaboration binding.

A fresh pinned agent-browser mount typed Co, selected Control, accepted it and
undid back to Co. The complete `/private/tmp/yore-retired-editor-after.png` capture
was inspected against the earlier shared-editor capture and known-good browser
reference. Options, selected row, documentation, text, caret and window chrome
remain present. Source and import gates pass, along with lint and formatting.

The first full run passed editor tests but exceeded the unchanged 100 ms Wren
all-module worker boot limit at 105.6 ms. An isolated run also failed (worker
118.8 ms, all-module worker 255.9 ms). System diagnostics showed load averages
around 20 with activity outside this task; this is diagnostic context, not a
proven cause. Only this task's two verification browsers were closed before a
full rerun. Failure logs are `/private/tmp/yore-editor-retirement-full.log` and
`/private/tmp/yore-editor-retirement-boot.log`. No test budget was relaxed.
The full rerun passes: 6,635 tests, 24 conditional skips, zero failures
(`/private/tmp/yore-editor-retirement-full-rerun.log`). All four gates pass.

### Review preparation and merged-main integration

The same-PR narrative is `blog/2026-10-05-one-editor-two-hosts.md`; its two images
use the documented committed-blog-media exception. Main through `059119528` was
merged, including native regular-file transfer #1396. Conflicts were localized
to desktop input dispatch and adjacent native exports: editing focus cancellation
and file-drop cancellation both remain; text-input and file-export exports both
remain. No transfer behavior was replaced with an editing-specific path.

The offline native FFI rebuild succeeds from the verified caches. The combined
Metal run passes four tests with 199 parent-process assertions: editor surface,
fresh-process Text rename/move/save/reopen, draft restoration/promotion/dialogs,
and real SDL file-drop ingress. The rebuilt library is
`/private/tmp/yore-native-text-ffi/libyore-skia.dylib`; build and native logs are
`/private/tmp/yore-editor-merged-{build,native}.log`. The complete merged selection
capture was inspected. Input evidence remains synthetic/OS-queued, not physical
HID/IME acceptance.

All four gates pass on the integrated source: full suite 6,664 passes,
30 conditional skips, zero failures (`/private/tmp/yore-editor-merged-full.log`).
The PR is prepared as a draft for review while the explicitly recorded acceptance
and host-capability gaps remain. This does not close the master epic or the full
editor/rich-text goal. Paragraph patch reconciliation awaits #1399's merge.

Draft PR #1400 is open with four inspected verification captures uploaded through
`gh pr edit --attach`. GitHub confirms the attachments in the PR body. No R2
upload was used. CI was in progress at publication; no merge is authorized.

### Selection undo/redo across hosts

Code-editor Mod-U now replays selection history before falling back to document
undo; macOS Mod-Shift-U and other platforms' Alt-U redo the same timeline.
Ordinary Input does not consume these shortcuts. Read-only editors may restore
selections but cannot use fallback to mutate document bytes. Directional ranges
and primary-caret identity are retained, while Yjs remains the collaborative
document-undo owner. Selection snapshots map through collaborative edits.

Selections attach to the current undo/redo branch event, with a bounded
selection-only root for each branch. A new edit invalidates redo selections;
normal document undo discards the selection steps it skips. Selection memory
counts against the existing 8 MiB history budget, with at most 32 snapshots per
branch event. No existing test or production memory budget was increased.
A temporary differential probe ran 5,000 mixed history operations against the
vendored reference commands, excluding no-op selection assignments, with matching
documents and carets. Fixed regression tests retain the discovered redo failures.
Repeated keyboard-movement grouping still needs parity work; this does not claim
all history-keymap behavior is complete.

The pinned agent-browser comparison against the existing `e4fe5a3bb` reference
ran typing X into abc, End, Mod-U twice, then Mod-Shift-U twice. Both hosts
reported Xabc/column 2, abc/column 1, Xabc/column 2, Xabc/column 5. Complete browser
captures `/private/tmp/yore-selection-history-browser-{before,after}.png` were
inspected, along with the native capture
`/private/tmp/yore-selection-history.png.selection-history.png`. Text, caret,
active row and surrounding window/desktop chrome are present. The native test
uses the shared keyboard broker over actual Skia/Metal, not physical HID input;
it passes 188 assertions with zero retained native resources.

Focused shared tests pass 47 cases and 269 assertions. All four gates pass:
full suite 6,671 passes, 30 optional skips, zero failures. Logs are
`/private/tmp/yore-selection-history-{focused,native,lint,format,typecheck,full}.log`.
The earlier pushed PR head's CI and host-driver E2E are green; this new change
requires its own pushed CI run. PR #1399 was checked and remains open, so the
paragraph patch has not yet been reconciled.

### Movement grouping and selection replay corrections

Keyboard and pointer movements now group same-shape selections within 500 ms
of the burst's first movement. Changing the input source, number of ranges or
caret/range shape starts another step. History replay and document changes break
the group; an unavailable undo does not. Logical/visual arrows and syntax
navigation share the keyboard classification; pointer drag uses its own group.
A timed differential probe with distinct keyboard/pointer movements and mixed
history commands passes 5,000 operations against the reference.

That probe exposed a skipped selection-redo case where later document undo had
to restore the retained caret rather than the original edit caret. Replay now
maps that replacement pair across the document change. The full suite then
caught an overbroad mapping regression in browser textarea reconciliation:
explicit post-edit directional selections must still be restored by redo.
The correction preserves authored transaction selections until a skipped
selection-history step actually replaces the pair. The original reconciliation
assertion is unchanged and passes, alongside new regression cases. Updated
multicursor replay snapshots remain charged to the existing history budget.

Pinned agent-browser compared two ArrowRight presses, Mod-U and Mod-Shift-U with
known-good `e4fe5a3bb`: both restore column 1 on undo and column 3 on redo. A second
comparison types into the middle of abc, interleaves selection undo with document
undo/redo, and ends with abXc and column 2 on both revisions. Complete
`/private/tmp/yore-selection-{group,replay}-browser-{before,after}.png` captures
were inspected. An initial changed-browser check still had the prior module
loaded; the comparison was rerun after reload. The final native Metal test
passes 192 assertions through synthetic shared keyboard-broker input; physical
HID/IME acceptance remains separate.

All four final gates pass: 6,675 tests, 30 optional skips, zero failures. Focused
shared/reconciliation tests pass 54 cases and 300 assertions. Final logs are
`/private/tmp/yore-selection-group-{focused,native,lint,format,typecheck,full}.log`.
Go to Line and indent-selection remain the next identified keymap gaps; the
broader capability/acceptance inventory and rich-text follow-up remain open.

### Shared Go to Line

Mod-Alt-G now opens a shared navigation field instead of falling through to Find
Next. It accepts absolute lines, signed relative lines, percentages and an
optional zero-based column (`3:2` selects the third line's third UTF-16 column).
The persistent buffer resolves and clamps positions without splitting the whole
document into lines. Navigation works read-only and changes no document bytes.
Invalid submissions close without moving the caret, matching the prior command.

The field is a child TextEditingSession with its own selection, history,
clipboard and provisional composition state. Enter cannot submit a preedit.
Closing, successful document replacement and parent disposal retire the field;
late field events cannot mutate the document. Opening Find closes navigation.
Native reuses the existing shaped panel fields, selection painting, pointer
hit-testing and candidate-caret geometry. Browser uses a labeled text field and
Go/Close buttons, projecting shared cancelable beforeinput and reconciling
uncancelable input. Typing undo is grouped by the shared buffer. Escape restores
editor focus only when the panel held focus, so a background close does not
steal another control's focus.

Pinned agent-browser compared `3:2` and `-1` with known-good `e4fe5a3bb`; caret
positions match. The prior editor normalized CRLF in its in-memory value, while
the shared editor retains those bytes. A repeated-open reference attempt lost
its fixture and eventually reported `about:blank`; it was treated as inconclusive,
then rerun in a fresh confirmed fixture. The final changed-browser journey also
checks `100%`, grouped field undo/redo, Escape and subsequent document typing.
Complete `/private/tmp/yore-go-line-browser-{before,after}.png` and
`/private/tmp/yore-go-line.png.go-to-line.png` captures were inspected: source,
label, editable field, caret, Go/Close actions and window chrome are present.
Native Metal passes 197 assertions, including provisional composition rejection
and post-commit navigation. This is synthetic keyboard-broker evidence, not
physical HID/IME acceptance.

A full run encountered unchanged timing assertions: Wren all-module worker boot
107.3 ms against 100 ms, and semantic updates 52.5 ms against that run's 26.0 ms
cold parse. Failure output is retained in
`/private/tmp/yore-go-line-full-timing-failures.log`. The isolated pair passes
139 tests (all-module worker 26.1 ms); no budget was relaxed. The two verification
browser sessions were closed before final gates.

Navigation callbacks also carry the existing child EditingSessionId. Native
painted controls and pointer drags retain that identity; browser composition
captures it at composition start. Shared admission rejects callbacks for a
closed/reopened field without changing the new field or document. A regression
test checks both stale editing and stale submission. The final focused parser,
navigation and browser-reconciliation set passes seven tests and 50 assertions.

Final gates pass on the lifetime-guarded implementation: full suite 6,679 passes,
30 optional skips, zero failures. Final logs are
`/private/tmp/yore-go-line-{focused,native,lint,format,typecheck,full}.log`.

### Language-aware indent-selection

Mod-Alt-Backslash now asks an owned worker for indentation edits, then commits
one shared history transaction only while document revision, language, editing
permission and selection intent are current. Read-only queries do not cancel
pending intent. Typing, selection changes, composition, focus changes and
replacement cancel it; disposal awaits worker termination. Parser work stays in
its existing bounded slices, without increasing a budget.

The intentional new `vendor/editor-indent/` bundle reuses the pinned language
services for JSON, HTML, Markdown and embedded JS/CSS. Its build manifest records
all 21 MIT-licensed packages; existing vendor artifacts are unchanged. It exports
analysis services, never constructs an EditorView, and does not own application
editing/history. The language package includes unused view helpers in the bundle;
this is not a claim that the entire bundled source is DOM-free. Worker-only
imports and a separate result contract keep it out of ordinary toolkit imports.
Wren/plain text have no indentation rule in the reference and remain no-ops.
HTML/Markdown processing-instruction bodies preserve that Wren policy.

The actual old indentSelection command matched 55 scratch comparisons over
selected line boundaries in JSON, HTML, Markdown, JS/CSS and Wren regions. The
committed analysis tests additionally cover mixed CRLF/LF preservation and lines
beyond the parser's initial viewport. Worker tests exercise actual module-worker
analysis, supersession, stale replies, recovery and exact retirement failure
identity. Session tests cover one-step undo and invalidation by selection,
content, language, permission and disposal.

Pinned agent-browser verification compared the known-good e4fe5a3bb server with
this branch: Cmd-Alt-Backslash produced identical JSON bytes and selection, and
browser undo restored the original source. The driver's `Backslash` alias did
not activate either revision; inspecting events identified the literal `\\`
argument as the working key. Complete before/after captures were inspected at
`/private/tmp/yore-indent-browser-{before,after}.png`: title/frame, five source
lines, gutter, nested indentation, selection and caret are visible. The native
Metal fixture passed 199 assertions, including the same command through the
keyboard broker with CRLF bytes and undo. Its complete
`/private/tmp/yore-indent-native.png.indentation.png` capture was inspected.
Native input here is synthetic; it does not establish physical HID/IME acceptance.

All four gates pass for this increment: lint, format:check, typecheck and full
test runner (6,690 pass, 30 conditional skips, zero failures; 129,281 assertions).
The explicitly enabled native Metal editor test above is additional evidence.

### Main integration after #1399

Integrated main through bcd4aeb14, including #1399 (4815b786d). The duplicate
break-word patch is reconciled: one implementation and one copy of its unit test
remain, together with the peer's native/CanvasKit Unicode geometry comparison.
Editor-specific wrapping/alignment stays in the editing path. Main's intentional
Ghostty update and dependency removal are retained without incidental changes.
All four gates pass after integration (6,698 tests pass, 31 conditional skips,
zero failures; 129,324 assertions). Explicit native Metal editing plus Unicode
paragraph comparison passes two tests and 236 assertions; paragraph regression
coverage passes nine tests and 13,389 assertions.

### Initial native layout profile after indentation

A fresh native renderer with unique plain-text lines (not repeated blocks that
could share a cached shape) measured first replacement plus frame on this host:
500 lines / 24,279 UTF-16 units: 21.94 ms total, 7.21 ms shaping, four shapes;
5,000 lines / 252,779 units: 86.34 ms total, 65.99 ms shaping, 40 shapes;
10,000 lines / 507,779 units: 122.13 ms total, 86.11 ms shaping, 79 shapes.
The scratch probe is `/private/tmp/yore-editor-open-profile.ts`; its log is
`/private/tmp/yore-editor-open-profile.log`. All native resources retired to zero.
These are single-run observations, not a performance gate or a general bound.
They establish that initial all-block shaping exceeds the main-thread work
budget and remains the next implementation gap. Existing block caching bounds
repeat edits/drawing but does not solve opening large files. Any lazy layout
must retain exact caret/hit geometry for materialized content, invalidate on
width/font/style changes, preserve viewport position as measurements arrive,
and own cancellation/retirement; invented glyph metrics cannot be presented as
measured geometry. Giant single paragraphs need separate coverage.

### Lazy native layout for fixed-strut, unwrapped text

Native code editing now derives exact vertical block extents from one measured
Skia strut and materializes glyphs only for visible paint or requested geometry.
This applies only to unwrapped, left-aligned paragraphs with explicit fixed line
height and no enlarged runs. Wrapped, naturally sized and enlarged text keeps
its measured layout path. Glyph x positions, hit tests and selection rectangles
always come from a real shaped block. Horizontal extent grows from measured
blocks; it is not represented as a precomputed full-document maximum.

Gutter searches, bookmark rows, folds and active-line fills use exact strut row
positions without causing offscreen glyph shaping. Source with identity display
projection no longer allocates two per-character offset arrays. CRLF, tabs,
folds, hints and password projection retain their existing explicit mappings;
optimizing those mappings is still open. Initial 10,000-line unique plain-text
profile changed from 79 shapes / about 122 ms total (86 ms shaping) to two shapes
/ about 12 ms total (1.16 ms shaping) on this host. These are individual measured
runs, not a raised budget or a claim about every file. Wrapped documents, giant
single paragraphs and a bound on all visited-block retention still need work.

The fixed-strut tests compare fractional-size vertical rows with a whole Skia
paragraph in CanvasKit and deferred caret/hit geometry exactly with the prior eager block
path. The latter distinction matters: an initial test found a ~0.004px glyph
position difference between a whole paragraph and the already-existing split
layout at fractional sizes. The lazy path preserves the eager block geometry;
no existing tolerance or performance budget was relaxed. Failure tests cover
retry after deferred shaping failure and complete disposal preserving an exact
`throw undefined` while still releasing the other owners.

The existing native editor regression passes 200 assertions. One optional
all-screenshot run exceeded the unchanged five-second timeout; its log remains
at `/private/tmp/yore-editor-lazy-native.log`. The subsequent run without optional
screenshot I/O passed in about 3.3 seconds. The large-file fixture separately
checks bounded first paint, line 9,999 reveal, typing/undo, exact restored caret,
shared-root pointer hit and zero retained resources. Passing screen coordinates
directly to the local editor surface first exposed a fixture error; it now uses
the shared root's real coordinate transform. These are synthetic input tests.
Complete first/last large-file screenshots and the known-good/current Wren
viewport captures were inspected. The Wren source, syntax colors, gutter,
selection/caret and clipping agree; host screenshot framebuffer heights differ.

### Native OS font fallback exposed by the Unicode fixture

The intact Unicode large-file fixture initially failed on emoji. A direct probe
confirmed accented/combining Latin worked, while `😀` and `仮` failed with missing
glyphs. Native font collections previously disabled fallback altogether.
The desktop now explicitly opts into an owned CoreText font manager after the
registered asset stack. The private `fonts.mm` peer supplies this OS service;
strict FFI callers retain asset-only behavior. No font files, vendor artifacts,
browser font stacks or runtime downloads are introduced. The offline FFI recipe
includes the peer in both compilation and provenance hashing.

Native tests cover emoji, Japanese, Chinese, Arabic and a joined family emoji,
actual drawing, measured strut height and zero resources before owner disposal.
The supplied Latin font raster is byte-identical with OS fallback enabled and
disabled; strict mode still throws for missing glyphs. The 10,000-line fixture
keeps its Unicode rows and passes distant edit/undo and pointer geometry. Complete
native first/distant-row and settled browser reference/current screenshots were
inspected. Both browser revisions retain 228,793 source units and select line
9,999 column 9. The current browser shows all visible gutter numbers; the old
reference shows only the first gutter number in this fixture. This comparison
does not assert pixel identity between the two editor implementations.

Final four gates pass: lint, format:check, typecheck and full tests (6,702 pass,
32 conditional skips, zero failures; 134,232 assertions). Explicit native tests
pass the editor (200 assertions), large Unicode layout (12), CoreText fallback
(16), and existing supplied-font/primitive/ownership comparisons. The broader
native run is **not entirely green**: seven tests pass and the existing on-screen
frame-receipt test fails because `presentedAt` stays zero after four submitted
and completed frames. It repeats in isolation under its unchanged two-second
receipt deadline. A read-only host check reports `CGSSessionScreenIsLocked=Yes`.
Thus actual on-screen presentation remains unverified in the locked session;
GPU rendering/readback is not physical-display acceptance. Logs are
`/private/tmp/yore-editor-lazy-native-final.log` and
`/private/tmp/yore-editor-frame-isolated.log`. No assertion, timeout or skip was
changed to conceal that result. Physical HID/IME and VoiceOver acceptance remain
open independently of the now-working glyph fallback.

### Deferred wrapped layout and scroll anchoring

Fixed-strut, left-aligned wrapped code now defers offscreen block shaping too.
Unlike the unwrapped path, its unmeasured vertical extent is explicitly an
estimate: logical line count times the measured strut. Preparing a viewport
measures its intersecting blocks and requested caret/popup anchors, then keeps
the first visible block and local y stationary as preceding estimates change.
Gutters and bookmarks query prepared blocks. Keyboard navigation recomputes
candidate geometry if measuring a neighboring block changes its coordinates.
Repeated block shapes update every matching extent; hit testing preserves the
local y before those updates so measuring earlier duplicates cannot move a hit.

The same sequential native profile measured the 10,000-line, 2,027,779-unit
wrapped case at 7.30 ms total / 1.20 ms shaping / two shape calls, compared with
542.35 ms / 530.29 ms / 79 calls before this change. The preceding 5,000-line
wrapped case measured 12.05 ms / 7.05 ms / two calls. These are individual warm
process observations, with cache reuse, not statistical cold-start guarantees.
The recorded profile ends with zero native resources. CRLF/tab projection still
costs about 30 ms for its 10,000-line fixture and remains separate work.

Regression coverage includes a repeated-block estimate/hit/scroll-anchor case
and actual CanvasKit comparison with eager Skia layout after out-of-order visits.
The explicitly enabled native fixture tests both wrap modes with 10,000 lines,
initial bounded shaping, navigation across an unmeasured predecessor, distant
caret reveal, edit/undo, pointer placement and complete retirement: two tests,
28 assertions, zero failures. Combined with the main native editor fixture,
the run passes three tests / 228 assertions in 3.33 seconds under unchanged
budgets. Complete native first-row and line-9,999 wrapped
screenshots were inspected for wrapping, gutters, clipping, active row and caret.
This is synthetic toolkit input plus actual GPU readback, not physical HID or
IME acceptance. The prior on-screen receipt failure remains unresolved.

Four gates pass for the implementation: lint, format:check, typecheck, full tests
(6,704 pass, 32 conditional skips, zero failures; 134,310 assertions). Targeted
paragraph tests pass 18 tests / 18,397 assertions. Initial sandboxed SDL launch
had no displays; the same native tests with authorized host display access pass.
Giant individual paragraphs, transformed offset storage, visited-block memory
bounds, accessibility, native network collaboration and physical acceptance
remain open; rich-text/Page still follows in the authorized stacked PR.

### Bound visited native paragraph owners

Deferred wrapped and unwrapped layouts now retain at most 16 native paragraph
owners in access order. Lightweight measured block heights and widths remain
available after eviction and survive unchanged-document updates. This preserves
scroll extents and avoids turning already measured wrapping back into estimates.
Revisiting an evicted block shapes it again through the same native text service.
The bound counts retained owners; it does not pretend to bound bytes inside one
giant paragraph or remove the existing document/projection storage cost.

The real native fixture traverses every block in both 10,000-line documents,
checks the owner bound after every frame, verifies each revealed caret is within
the viewport, then returns to line one and matches the original caret bounds
exactly. Both tests pass 508 assertions in 2.82 seconds including optional GPU
screenshots, under unchanged test deadlines. Complete post-eviction wrapped and
unwrapped screenshots were inspected against the prior first-row captures:
content, Unicode, gutters, wrapping, clipping, active row and caret are intact.
The final host disposal leaves zero native resources. Input is synthetic, and
readback does not resolve the separate physical-display/HID/IME acceptance gaps.
Model tests additionally preserve exact failure identity during eviction and
prove that a retired owner is not disposed twice after a failure.

Final four gates pass: 6,706 tests, 32 conditional skips, zero failures;
134,485 assertions. Targeted paragraph geometry/retirement tests pass 20 tests
and 18,572 assertions. The combined main native editor and traversal suite passes
three tests / 708 assertions in 5.15 seconds total, with each test below its
unchanged five-second deadline. The earlier on-screen receipt test is not part
of that passing subset and remains documented separately.

### Sparse source/display offset mappings

Native display projection now stores mappings as identity and constant runs,
instead of two number arrays with an entry per UTF-16 unit. Ordinary spans are
copied and mapped in bulk. Tab expansion, CRLF removal, password masking, folds,
and inserted hints retain their previous source/display boundary semantics.
Hint and fold boundaries stop bulk spans; special-character scanning advances
without rescanning the remaining document for every hint. The shared document,
selection and history remain authoritative and unchanged.

The first compressed implementation still called its builder per character and
regressed the 10,000-line CRLF/tab probe to 64 ms. It was not published. Bulk runs
reduced the same sequential warm-process probe to 13.15 ms, versus approximately
30 ms with dense mappings. A million ordinary units around a 12-unit inserted
hint require three mapping runs. Dense-reference tests cover mixed identity,
constant and discontinuous mappings, bulk boundaries and terminal offsets.
This does not claim that alternating transformations compress to constant space,
or that giant-paragraph shaping and document rebuilding are solved.

Four gates pass: 6,710 tests, 32 conditional skips, zero failures; 145,694
assertions. The combined native editor and large-layout tests pass 708 assertions;
the native screenshot run independently passes 200. Complete current hint,
fold and CRLF/tab-edit screenshots were inspected. Hint and fold PNGs are
byte-identical to the earlier `/private/tmp/yore-editor-lazy.png` captures.
The native evidence remains synthetic input and GPU readback; physical display,
HID/IME, accessibility and actual native network collaboration remain open.

### Focused native text accessibility contract (in progress)

Inspection found no actual text-accessibility peer in the SDL/Metal host: it
currently publishes caret geometry for IME placement only. The separate historical
macos-host addon contains an accessibility probe, not this editor's text service.
The current working change adds a renderer snapshot using exactly the existing
focused/eligible editing target. It reads the shared session, includes selection
and revision, exposes the active Find/Replace or Go To Line child field, and masks
password contents before any host serialization. Search-field presentation now
carries the existing child session identity, matching Go To Line, so queued OS
actions can eventually reject retired/replaced targets without another editor owner.

Targeted model tests pass (38 tests / 220 assertions with shared editing coverage)
and typecheck passes. The native focused-target fixture passes 203 assertions,
including password redaction and no accessible editing target after disposal.
This is **not yet AppKit accessibility**: native element publication, notifications,
text-range queries, guarded queued setters and VoiceOver acceptance remain to be
implemented and verified. The host adapter will follow AppKit's text element
contract, including [selected text ranges](https://developer.apple.com/documentation/appkit/nsaccessibilityprotocol/accessibilityselectedtextrange())
and [selected text setters](https://developer.apple.com/documentation/appkit/nsaccessibilityprotocol/setaccessibilityselectedtext(_:)).
No native accessibility capability is advertised by this intermediate snapshot.

The in-progress text-service bridge now admits selection and selected-text
replacement only against the exact current session, field and revision. It
rejects invalid UTF-16 ranges, composition changes and read-only replacement;
accepted input uses the ordinary shared transaction/undo path. Renderer tests
exercise stale action rejection, accepted replacement/undo, password redaction
and rejection after disposal. The fixture needed its ordinary select-all render
flush before subsequent typing; the first test run omitted that flush and failed,
then passed with the real toolkit scheduling respected.

A private AppKit peer now exists in `text-accessibility.h/.mm`. It publishes a
text element and selection, queues setters with owner token plus revision, and
never mutates its own text snapshot in response to a setter. Detach clears the
callback and snapshot, including references held by an external accessibility
client. `clang++ -fsyntax-only -Wall -Wextra` passes; an in-process AppKit selector
probe verifies publication, queued setters, unchanged snapshot, read-only and
composition rejection, and retained-element retirement. Probe source/results:
`/private/tmp/yore-editor-ax-peer-test.mm` and `.log`. This remains uncommitted
integration work: FFI/SDL event-pump wiring, range geometry, multiple selected
ranges and actual VoiceOver acceptance are still outstanding. The probe is not
an OS-queued or physical assistive-technology journey.

The private peer is now wired into the verified native FFI build and the existing
SDL desktop pump. A publication lease holds the shared session/field/revision;
focus loss clears it, repeated unchanged reads do not serialize another snapshot,
and queued stale actions cannot retarget another editor. The peer distinguishes
single-line text fields from multiline editors and uses AppKit screen coordinates.
Native setters enqueue events 17/18 into the existing host queue.

The first full round trip exposed missing text length on non-SDL-produced events:
the bytes were present but the TypeScript decoder received length zero. The
common transfer boundary now derives length from every event's actual payload.
A committed conditional native test exercises AppKit selector calls through the
real queue/FFI/shared editing owner, including payloads beyond the initial buffer,
embedded NUL preservation, stale replay rejection, shared undo and teardown.
The initial version passes 13 assertions with zero native resources. These are
in-process synthetic AppKit selectors, not VoiceOver/physical acceptance.
Multiple selected ranges, parameterized range geometry and assistive-technology
acceptance remain open; the snapshot bridge is not a complete accessibility tree.

Final validation for the connected peer: all four repository gates pass
(6,713 tests, 32 conditional skips, zero failures; 145,727 assertions). The
explicit native accessibility round-trip plus editing/layout suite passes four
tests / 730 assertions, each within its unchanged deadline. No claim is made
about the separately failing on-screen frame-receipt gate or physical VoiceOver.

### AppKit multiple selections

The focused text snapshot now retains the full selection set and primary index.
The host publishes all NSRanges with the primary first, preserving the shared
editor's primary selection while using AppKit's directionless range representation.
Secondary-only changes trigger the selection notification. The AppKit multiple
range setter queues one selection-set action (event 19), guarded by the same
owner/revision/composition checks. Empty, malformed and out-of-bounds sets are
rejected; the shared buffer retains normalization and transaction ownership.
Repeated unchanged snapshots reuse the serialized selection array.

The native round-trip regression now sets two ranges through AppKit, reads both
back with primary ordering, replaces both through the ordinary shared insertion
path, and verifies one undo restores text and both ranges. The combined native
suite passes four tests / 741 assertions with zero retained native resources.
This covers synthetic in-process selectors through the real queue and FFI, not
physical VoiceOver. Parameterized range geometry and VoiceOver acceptance remain
open, as do the separately documented broader editor and rich-text requirements.

All four repository gates pass for this increment: 6,714 tests, 32 conditional
skips, zero failures; 145,737 assertions. Existing deadlines and budgets remain
unchanged. The separate on-screen frame-receipt failure remains unresolved.

### Measured visual rows for accessibility (in progress)

A direct AppKit NSTextView reference probe confirmed that line-for-index and
range-for-line use wrapped visual rows: a single newline-delimited sentence at
70 points wide reports four distinct lines. Implementing these queries by
counting newline characters would be wrong. Probe source/output are
`/private/tmp/yore-ax-line-reference.mm` and `.log`. Apple's
[range-for-line contract](https://developer.apple.com/documentation/appkit/nsaccessibilityprotocol/accessibilityrange(forline:))
also prefers including the terminating newline.

Both pinned CanvasKit and native Skia already expose measured line metrics.
Yore's shared Skia API and native FFI now expose the same `getLineMetrics` data,
including UTF-16 boundaries, hard breaks and measured baseline/width/height.
Inspection of the pinned native `TextLine::getMetrics` confirms its public
indices are already converted to UTF-16. A native/CanvasKit differential test
passes 119 assertions across narrow/wide layouts, CRLF, blank/final lines,
combining text and a supplementary Unicode code point. Metrics match exactly;
this test is about indices/layout and does not claim font fallback acceptance.

Retained editing layouts expose measured rows while clamping away their private
caret sentinel. The row test checks wrapped boundaries, final empty line,
measured caret/row agreement and rejection after disposal. Typecheck passes.
The changes are not yet published: connecting AppKit range/line queries to these
measured rows, handling unmeasured offscreen blocks, and VoiceOver acceptance
remain required work. No guessed logical-line query has been installed.

Document-level measured-row mapping now translates block-local UTF-16 boundaries
and baselines into document offsets, retaining the separator omitted from each
shaped block. Final empty lines and EOF caret queries remain represented. It
resolves requested blocks before collecting positions, so measuring repeated
blocks cannot invalidate rectangles already returned earlier in the query.
Global visual row numbers remain `null` when an earlier wrapped block lacks
measured rows; a caller cannot mistake estimated heights for an exact ordinal.
Fixed-strut unwrapped row counts remain exact without offscreen glyph shaping.

Lightweight row metadata survives native paragraph-owner eviction and unchanged
updates, and is invalidated by changed layout context. Tests compare all row
boundaries with a whole paragraph, visit distant blocks out of order, check final
empty/EOF rows, exercise eviction and resize-context invalidation, and enforce
no reshaping for retained metadata. The paragraph suites pass 23 tests / 21,339
assertions; typecheck passes. One newly written shape-count assertion initially
counted the shared strut/final-empty owner twice; the test now correctly requires
two total shapes for the distant query, a stricter count than its initial three.

Still uncommitted: AppKit publication/query integration must populate missing
row metadata incrementally and preserve viewport anchoring. Synchronously shaping
all preceding blocks just to answer a global line-number query would reintroduce
the measured full-document stall. Geometry and line availability must be explicit
until their measurements exist; physical assistive-technology acceptance remains
outstanding.

### Incremental visual-row indexing

Added a one-unknown-block measurement step to the retained paragraph owner.
It preserves the current viewport's block/local-y anchor while preceding wrapped
estimates become measured heights. A complete row table stays unavailable until
all block metrics are known, then retains its identity until the layout changes;
reading that table does not recreate evicted native paragraphs. Unchanged blocks
retain their row metadata across edits, while changed layout keys invalidate it.
This is a block-count bound, not a time/byte bound for giant individual paragraphs.

The CanvasKit-backed regression exercises a distant viewport, incremental
completion, exact row ordinals, stable publication identity, unchanged updates,
changed trailing text, invalid coordinates and disposal. The paragraph suites
pass 24 tests with 21,366 assertions (log:
`/private/tmp/yore-editor-incremental-rows.log`). Native accessibility publication
of these rows and AppKit line/geometry selectors remain to be connected; this
helper alone does not establish VoiceOver acceptance.

### Native visual-line accessibility publication

The focused renderer now advances the row index and projects its complete table
back to document UTF-16 offsets. AppKit receives no line table while measurements
are incomplete. Once ready, its line-for-index, range-for-line and insertion-line
selectors use measured visual rows, including soft wraps and the final empty row.
The native ABI rejects malformed, discontinuous or incomplete tables. Panel-field
rows are published only when their retained shape matches the current field text.
Document and panel tables are cached to avoid repeated native metadata extraction.

The actual AppKit probe covers unavailable rows during incremental measurement,
wrapped row lookup, invalid indices, terminal empty lines, and retirement. The
expanded source contains tabs, Unicode and an inlay hint, testing source/display
offset projection through the native ABI. The native editor suite passes four
cases with 2,373 assertions before the additional CRLF fixture rerun. This remains
in-process selector evidence, not physical assistive-technology acceptance.
Range-to-screen geometry and VoiceOver journeys are still unfinished.

Final verification for this increment: all four gates pass, with 6,718 tests,
33 conditional skips, zero failures and 148,531 assertions. The final CRLF/tab/
Unicode/inlay AppKit fixture passes 1,656 assertions in 1.49 seconds; the explicit
native/CanvasKit line-metrics comparison passes 119 assertions. The other three
native editor/layout cases passed in the preceding native-suite run, with zero
retained resources. Logs use `/private/tmp/yore-editor-ax-lines-` with suffixes
`lint.log`, `format.log`, `final-typecheck.log`, `full.log`, `crlf-native.log`,
`native-all.log` and `metrics.log`. Optional native tests skipped in the ordinary
suite were exercised explicitly where described above. No physical VoiceOver,
HID or on-screen presentation acceptance is claimed by these selector tests.

### On-demand native accessibility range geometry

The renderer now answers enclosing range rectangles from the same paragraph
geometry used by selection painting. Incremental row measurement also records
full-block and separator bounds; an enclosing selection reuses those bounds and
only partial edge blocks can recreate evicted glyph owners. The regression spans
2,304 wrapped logical lines, checks exact equality with existing selection
rectangles, and checks the at-most-two edge-owner cost. Unmeasured global geometry
remains unavailable rather than returning estimated coordinates.

AppKit requests geometry through a same-main-thread Bun FFI callback, guarded by
the published token/revision and the current shared session/field/revision. The
renderer applies editor scroll, padding/gutter and tree transforms; the native
peer converts the resulting host rectangle to AppKit screen coordinates. Setters
still use the event queue. Read-only geometry does not add a second editing owner.
Callback exceptions cannot unwind through Objective-C: the FFI records them and
raises the exact value, including `undefined`, at the next host boundary. Peer
retirement detaches the callback before its executable FFI allocation is closed.

The first real AppKit test crashed before entering JavaScript. The macOS crash
report and dylib disassembly located the invalid indirect call in the escaping
Objective-C block. The enclosing C++ boundary lambda captured the function
parameter by reference; the block inherited that stack reference. Copying the
callback into a local value inside the boundary gives the block a value with the
right lifetime. No upstream report was filed. LLDB attach was unavailable under
the machine's debugger policy, so crash-report/disassembly evidence was used.
The corrected native test passes 1,671 assertions, including source-offset range
geometry, an ordinary Input caret, stale snapshots, invalid ranges, incomplete
measurements and exact callback failure propagation. These remain in-process
selector tests, not VoiceOver or physical HID/IME acceptance.

A separate test-oracle correction matters: a single giant SkParagraph produced
about 0.108px different maximum x from the editor's independently shaped blocks.
The new cache must match the geometry actually painted. Its regression now
compares exactly with the existing selection rectangles rather than widening a
tolerance against a different shaping strategy. The small bundled UI test font
also lacks the initial emoji fixture; that cache test uses supported text, while
the native AppKit fixture retains CRLF, tabs, Unicode and inlay hints with actual
CoreText fallback. No existing test threshold was relaxed.

Final range-geometry verification: lint, format, typecheck and the full test gate
pass (6,719 passing, 33 conditional skips, zero failures; 148,549 assertions).
Explicit native editing/layout/accessibility passes four cases, 2,388 assertions,
zero retained native resources; all individual tests remain below the unchanged
five-second limit. Logs: `/private/tmp/yore-editor-ax-frame-{lint,format,final-typecheck,full,native-all}.log`.
Point-to-text accessibility, broader accessibility-tree navigation and physical
VoiceOver acceptance remain separate work. This increment adds enclosing range
frames; it does not claim those other capabilities are complete.

### Native accessibility point-to-text queries

The native paragraph adapter now exposes Skia's closest-glyph metadata, matching
the already-present CanvasKit API. The shared editing layout checks the measured
grapheme rectangle before returning a UTF-16 range: the right half of a glyph
must identify that glyph rather than the next insertion point. Points in empty
space, beyond the editor viewport, or on inlay-hint glyphs return no document
range. Displayed tab spaces map back to their single source tab. The renderer
inverts the same ancestor transforms used by pointer input, and AppKit converts
screen coordinates to host coordinates before entering the guarded read-only
callback. The existing publication token, shared revision, callback error and
retirement rules also apply to point queries.

A CanvasKit-backed test checks both halves of every supported fixture glyph and
rejects surrounding empty space. Native/CanvasKit differential coverage now also
compares measured grapheme ranges, bounding rectangles, direction and ellipsis
flags at several points per visual line, with exact equality. The AppKit fixture
checks source tabs, combining marks, emoji and right-to-left Hebrew, using actual
CoreText fallback; it also rejects a point on an inlay hint and stale text. The
final bidi fixture passes 2,225 assertions in 2.09 seconds. These are synthetic
in-process AppKit selector calls, not physical VoiceOver acceptance. Broader
accessibility-tree navigation and physical acceptance remain open.

Final point-query verification: all four repository gates pass (6,720 tests,
33 conditional skips, zero failures; 148,585 assertions). The explicit native
suite passed four cases / 2,412 assertions before the final bidi fixture, whose
separate native run passed 2,225 assertions; all individual tests remain within
the unchanged five-second limit and retire native resources. Exact native versus
CanvasKit line/glyph metadata comparison passes 119 assertions. Logs use
`/private/tmp/yore-editor-hit-range-` with suffixes `lint.log`, `format.log`,
`final-typecheck.log`, `full.log`, `native-all.log`, `bidi-native.log` and
`parity.log`. Ordinary-suite native skips are conditional, not acceptance passes.

### Single-long-line stall: measured baseline and next implementation

Added `scripts/native/text-editing-profile.ts`, a diagnostic surface profile using
the real native host's existing trace hook. It measures 10k, 100k and 1m UTF-16
units in one logical line, both wrap modes, and separates document replacement
from native paragraph build/layout calls. Frame-capacity waiting is excluded
from each sample. It performs ordinary disposal, awaits retirement and rejects
retained resources. This is a diagnostic, not a performance acceptance test or a
physical input journey; it adds no relaxed budget.

Run with the verified library and isolated profile:

```sh
YORE_SKIA_FFI_LIBRARY=/private/tmp/yore-native-text-ffi/libyore-skia.dylib \
TMPDIR="$HOME/Library/Application Support/Yore Native Test/text-editing-journeys" \
bun scripts/native/text-editing-profile.ts
```

The durable profile's sequential warm-host baseline measured the million-unit
line at 243.07ms unwrapped / 203.30ms wrapped. Document replacement was about
0.02ms, native paragraph build about 0.003ms, and the first layout call
181.07ms / 167.83ms. The second layout call took 9.44ms / 11.50ms. Earlier scratch
runs showed the same dominant phase (first layout 176–190ms). Resource count
returned to zero. Logs: `/private/tmp/yore-editor-long-line-durable.log` and
`/private/tmp/yore-editor-long-line-phases.log`. These are individual samples,
not statistical latency claims. The stall remains unfixed.

The evidence points to asynchronous whole-paragraph layout, not arbitrary text
cuts: cuts can change contextual shaping and bidi resolution. The native ABI
currently requires the OS main thread and owns a global handle registry; moving
existing handles into a Bun Worker would violate that ownership. FontCollection
also holds mutable caches shared by ordinary builders. The next implementation
must isolate paragraph/font layout state for a background job, keep SDL/GPU and
handle registration on the main thread, and adopt a completed result only for
its exact session/source/style/width request. Cancellation must await job
retirement rather than force-exiting or dropping a live native owner. Shared
editor publication and geometry-dependent input need an explicit pending-layout
state; stale glyph geometry must not be reported as the new document's result.
No thread-affinity guard has been relaxed and no parallel document authority is
proposed. Remaining non-shaping frame cost will be remeasured after that change.

### Native paragraph layout-job ownership layer

Added optional native `prepareAsync` / `buildAsync` paragraph-builder operations.
Preparation must precede builder commands. It snapshots asset-family registrations
into a separate provider/FontCollection and gives the job a separate CoreText
fallback manager when fallback is enabled. Only immutable SkTypeface objects are
shared (the pinned SkTypeface public contract explicitly allows thread sharing).
The existing synchronous path keeps its existing font-cache behavior.

Dispatch transfers the builder to a bounded native background job. The worker
builds the whole paragraph, computes discovery/final layout and UTF-16 line
metadata, then publishes readiness with release/acquire ordering. It never reads
or writes the main-thread handle registry and does not own SDL/GPU objects. Result
adoption occurs on the main thread. A pending job rejects release; the async FFI
operation waits for readiness, adopts its paragraph and retires the native thread
before resolving. A transferred builder rejects later mutation. Invalid dispatch
is rejected before transfer. Existing thread-affinity guards remain intact.
The four-outstanding-job bound is explicit; surface integration still needs
coalescing/admission and exact pending-request retirement rather than overflowing
that bound during edits or across windows.

Native tests compare synchronous/asynchronous styled Unicode metrics, range boxes
and raster pixels exactly; prove that a font registered after preparation changes
a fresh collection but not the prepared job; verify intrinsic width policies with
the editor's existing `applyRoundingHack: false`; and run a 1.05m-unit paragraph
while a main-thread timer advances. Dispatch is asserted below 50ms, and early
owner disposal must report the pending job rather than blocking or silently
releasing it. After awaiting the job, disposal leaves zero native resources.
The font negative control initially reused a collection's prior family-resolution
cache; a fresh prepared collection makes that control deterministic. The width
fixture initially used Skia's default rounding rather than the editor's actual
policy; aligning that fixture with the existing editor policy did not relax its
single-line or precision assertions.

Explicit native editing/layout/accessibility plus layout-job tests pass seven
cases and 2,972 assertions. This is a tested host capability, not an integrated
long-line fix: the current editor still calls synchronous layout. The next step
is shared pending-layout publication, source/style/width identity checks and
geometry-dependent input coordination, followed by the same profile and real
editing journeys. No giant-paragraph responsiveness acceptance is claimed yet.

Verification for the job layer: lint, format and typecheck pass. The first full
suite run failed the unchanged Wren semantic-token timing comparison (cold
20.60ms, edited median 28.49ms). Its isolated rerun passed (cold 20.5ms, edited
11.6ms), then a full rerun without overlapping gates passed: 6,720 tests,
36 conditional skips, zero failures, 148,585 assertions. No Wren source,
assertion, timeout or CI flag changed. New native job tests are among the
conditional skips and were explicitly enabled in the seven-case native run.
Logs: `/private/tmp/yore-editor-layout-jobs-{lint,format,final-typecheck,full,full2,wren-isolated,native-all}.log`.

### Admission before native paragraph allocation

Added an optional paragraph-factory `runAsync` capability backed by a shared
four-slot native admission queue. Admission happens before builder allocation,
so queued cancellation does not create native resources. Once admitted, an
operation retains its slot until it has awaited native retirement; aborting its
signal cannot release capacity early or discard the result. Synchronous throws,
rejections (including `undefined`), and queued abort reasons retain identity.
Browser factories do not advertise this native capability.

Four queue tests pass (23 assertions). Explicit native FFI paragraph-job tests
pass (4 tests, 47 assertions), including twelve jobs across two independent
owners: peak concurrency is four and both owners retire with zero resources.
Configured typechecking passes. This is admission infrastructure; shared editor
layout has not yet switched to asynchronous scheduling, so the previously
measured long-line main-thread stall is still an open integration item.

Shared `SkiaParagraphText.editingLayoutAsync` now uses the same preparation and
retained editing geometry wrapper as synchronous layout. Only native factories
advertise admission. Builders are created inside the admitted operation; abort
or service disposal after dispatch waits for the job, deletes its result, and
preserves the failure. Native jobs now accept zero-width layout (the synchronous
paragraph contract); negative widths remain rejected before transfer.

Explicit native job/shared-paragraph tests pass: 5 tests, 374 assertions. Exact
sync/async comparisons cover empty and styled Unicode text, combining marks,
emoji, RTL runs, terminal newlines, wrapping, all three horizontal alignments,
and 0/90/400-pixel constraints, with matching lines, rectangles, carets and hits.
Cancellation leaves zero owned paragraphs and native resources. The admission
queue also covers a 10,000-operation synchronous-failure burst without recursive
stack growth. Surface pending-layout adoption and awaited host retirement remain
next; no claim that the editor's long-line stall is fixed yet.

Validation for this shared async-layout layer: all four configured gates pass.
Full suite: 6,725 pass / 38 conditional skips / 0 fail, 148,610 assertions.
The five native paragraph-job tests are conditional in that ordinary run and
were explicitly enabled separately with the rebuilt FFI library (374 assertions,
no skips). Shared paragraph/admission tests: 22 pass, 21,217 assertions. This
layer changes no editor presentation yet; no new screenshot or physical-input
acceptance is claimed.

### Asynchronous paragraph-cache preparation

`SkiaEditorParagraphs` now accepts an optional background shape factory and
provides `prepareAsync` plus awaited `settled` retirement. Repeated requests for
one block share a job. Successful document replacement aborts the old generation;
a late result is disposed instead of publishing stale metrics. Disposal cancels
queued work and awaits admitted work through the existing retirement service.
Cancellation reasons are distinguished by exact owner identity; unrelated
failures, including `undefined`, remain failures. A synchronous geometry request
that wins the race retains its owner and retires the duplicate background shape.
Wrapped preparation preserves the existing block/local-y viewport anchor.

Shared paragraph/cache tests: 32 pass, 21,448 assertions. Explicit native tests:
6 pass, 380 assertions, including replacement during actual native shaping,
exact current caret geometry and zero resources after awaited cache retirement.
This is the cache layer: the editor surface still invokes synchronous preparation,
and non-lazy paragraph updates still require surface-policy integration. It does
not yet remove the measured interactive long-line stall.

Configured lint, formatting and typechecking pass. Initial full suite: 6,730
pass / 39 conditional skips / 1 failure, solely the existing Wren all-module
worker startup budget (123.8 ms versus unchanged 100 ms). Its isolated rerun
passes at 67.2 ms; no budget, timing assertion, code or CI mode changed. Full
rerun remains pending at this evidence entry.

The cache-layer full rerun passed unchanged: 6,731 pass / 39 conditional skips /
0 fail. The initial Wren timing failure remains recorded above.

### Native renderer waits for background text retirement

`SkiaText` exposes native async capability and a lifetime-only `layoutsSettled`
barrier. Requesting surfaces retain ownership of results and failures; disposal
rejects before releasing fonts if requests remain outstanding. Native renderer
cleanup now returns a shared in-flight promise, immediately retires the host,
awaits environment retirement and text requests, then releases fonts and the FFI
owner. Existing native renderer callers now await that promise, including rollback.

Native paragraph tests: 7 pass / 386 assertions. Existing Metal editor/layout/AX
suite: 4 pass / 2,942 assertions. A separate real-native close-during-layout test
passes 5 assertions: immediate UI retirement, shared concurrent-close promise,
result retirement before completion, zero resources. Its initial fixture used an
unregistered `code` font role; corrected to the host's actual `mono` role without
changing acceptance assertions. These are synthetic native operations, not physical
HID or IME acceptance. Configured lint, formatting and typechecking pass; full
suite for the combined changes is running.

Combined-change full suite passed: 6,731 pass / 40 conditional skips / 0 fail,
148,638 assertions. All four gates pass. Explicit native tests above cover the
conditional paragraph jobs and native editor teardown; no budgets were changed.

### Background draw adoption (input integration still pending)

The editor draw path now defers uncached blocks of at least 16,384 UTF-16 units
when the host advertises async layout. It displays `Preparing text…`, clears
stale hit targets and exposes no caret bounds until exact shaping is available.
Completion preserves the matching viewport anchor and invalidates the surface;
replacement and disposal use the cache generation and environment retirement.
Browser factories retain synchronous behavior. Existing native tests now await
pending layouts when asking for completed geometry, without changing timeouts,
geometry assertions or work/resource budgets. The resource probe counts both
sync and async shapes.

Actual native profile: million-unit initial frames are 23.73 ms unwrapped and
27.97 ms wrapped (previous synchronous baseline about 243/203 ms). Awaited
layout plus repaint takes 378/440 ms; this is input-thread scheduling improvement,
not a claim of faster total shaping. Zero native resources on exit. Complete
pending/ready screenshots inspected at `/private/tmp/yore-editor-async-draw.*.png`:
window chrome, explicit pending state, then wrapped document and caret, clipped
to its body. This is a diagnostic native surface, not a physical input journey.

Explicit native journeys pass (6 tests / 2,955 assertions). After extending the
resource spy to async owners, the layout subset passes 4 tests / 521 assertions,
including replacement and close during background shaping. Important remaining
work: geometry-dependent input and accessibility still use synchronous queries,
and non-lazy aligned/mixed-style updates still need asynchronous policy. This
change alone does not eliminate every interactive long-line stall.

### Pending accessibility geometry and input activation

Accessibility now requests the same deferred layout as drawing. Large missing
viewport, range-edge, and next-line-index blocks are prepared in the background;
queries return unavailable geometry until exact data exists. Native snapshots
retain current document text and publish a null caret while pending. Unsplit
horizontal paragraphs (including centered text and enlarged styled runs) now
start with estimates when async shaping is available instead of eagerly shaping
in `update`. Vertical editing retains its synchronous policy for now.

Reviewing the native pump found an input-lifecycle hazard: a null caret had also
meant stop SDL text input. Activation and geometry are now separate. The pinned
SDL 3.4.16 `SDL_keyboard.h` documents a null `SDL_SetTextInputArea` rectangle as
clearing the candidate area; it does not require stopping input. Focused pending
editors keep input active without inventing caret coordinates. A native query
verifies SDL's actual activation state.

The giant-paragraph regression now guards against any large synchronous shaping
from pending accessibility queries or aligned updates. It passes 18 assertions,
including real SDL active/inactive transitions, stale-result rejection and zero
resources after close. The preceding full native editor/layout/AppKit run passed
6 tests / 2,961 assertions; shared paragraph/cache tests pass 33 / 21,457.
Geometry-dependent keyboard/pointer requests still need deferred sequencing;
physical HID/IME acceptance remains unproven.

Final validation for draw/accessibility/activation integration: all four gates
pass. Full suite: 6,732 pass / 40 conditional skips / 0 fail, 148,647 assertions.
Explicit native editor/layout/AppKit/background-job set: 13 pass / 0 skips /
3,351 assertions. Native conditional coverage was enabled with the rebuilt FFI
library; resource/time budgets remain unchanged. Browser comparison and updated
PR attachments remain to be refreshed before publishing this UI change.

### Ordering input that waits for geometry

Added a host-input queue with no document/selection authority. Ready actions still
execute synchronously. An action that explicitly suspends before mutation retries
after its layout, keeping later host input behind it. Closing cancels undelivered
actions but awaits the active layout; deferred errors retain identity, including
`undefined`. Surface keyboard/pointer dispatch and clipboard side effects now use
this ordering. Text, preedit, composition cancellation and selection arriving after
a waiting action are queued together. Accessibility mutations revalidate their
original publication lease at execution. Programmatic document commands and remote
edits continue through their existing shared session authority.

Four queue tests pass (16 assertions). The real-native ordering test passes 13
assertions: pending Shift-Right, copy, typing and paste preserve order; preedit /
cancel / commit do not leave composition active; pointer down/up precede queued
typing. A guard rejects any synchronous large shaping in this fixture. Clipboard
service values are controlled for order verification; this does not claim physical
OS clipboard or HID/IME acceptance. Remaining input work: navigation can request
uncached geometry outside the initially prepared viewport, which still needs the
same deferral policy. Broad native regression is running.

Broad native regression passed: 14 tests / 0 skips / 3,364 assertions. The
configured typecheck and full suite are running after the final combined-retirement
change. Earlier lint/format/typecheck passed; no budgets or timeouts changed.

### Navigation beyond prepared blocks and the multi-cursor cache boundary

Large missing geometry now raises an explicit paragraph-preparation request during
host input. The surface schedules that exact block and retries the same queued
action before committing it. A PageDown regression starts in a cached short block,
reaches an uncached large block, then types only after the caret has moved; it
passes 9 assertions with a synchronous-shaping guard.

Review found a potential retry cycle with more requested caret blocks than the
sixteen retained paragraph owners. Exact local caret measurements now outlive
owner eviction, limited to the currently requested offsets and cleared on document
layout replacement. Navigation retains completed per-cursor geometry across
retries, restarting it when the document, selection, typography, viewport height,
or measured layout revision changes. This preserves the existing native-owner
limit instead of raising it. A native twenty-block/twenty-cursor case navigates,
types once at every cursor, and undoes to the exact original bytes: 7 assertions,
no synchronous large shaping, zero resources. Shared tests explicitly confirm
sixteen retained shapes and no repeated shaping after prepared-caret eviction.

Latest targeted shared queue/paragraph tests: 38 pass / 21,499 assertions.
Native broad regression is running. Programmatic document replacement during
queued host input still needs an explicit ownership audit; current queue leases
check mounted editing-session identity, while the shared replacement protocol
also carries request and base-revision identity. Browser comparison / PR evidence
refresh and physical acceptance remain outstanding.

Final input/frontier validation: all four gates pass. Full suite: 6,737 pass /
40 conditional skips / 0 fail, 148,689 assertions. Explicit native set: 16 pass /
0 skip / 3,380 assertions, including PageDown across an unprepared block and
navigation/type/undo across twenty large cursor blocks. Existing native resource
and per-test time budgets are unchanged. These host-queued tests remain distinct
from physical HID/IME acceptance.

### Whole-document replacement retires queued host input

Mounted session identity alone does not identify the document targeted by queued
input: a programmatic replacement deliberately retains the session. Presentations
now expose the last accepted replacement request identity from the existing
replacement protocol. Queued host actions capture both identities and discard
themselves when either changes. Ordinary typing and remote edits retain that
identity; rejected or composition-deferred replacements do not advance it.
An accepted identical-byte replacement does advance it.

The native regression queues navigation, typing and Copy behind background
geometry, replaces the document in the same session, and verifies both unchanged
replacement bytes and no clipboard effect. It passes 17 assertions on actual
native GPU layout; clipboard effects are controlled test callbacks. Shared
session tests pass 37 cases / 210 assertions. All four gates pass: full suite
6,738 pass / 40 conditional skips / 0 fail, 148,700 assertions.

Browser comparison used the existing reference `e4fe5a3bb` on port 8032 and this
worktree on port 8031, driven only by pinned `bunx agent-browser`. Complete
screenshots show the same three-line fixture, active-line background, window
chrome and status counts. Navigation, insertion and undo restore the fixture in
the current browser. Captures: `/private/tmp/yore-editor-replacement-browser-before.png`
and `/private/tmp/yore-editor-replacement-browser-after.png`. These checks do not
establish physical native HID, IME or VoiceOver acceptance.

### Shared Unicode navigation avoids repeated document segmentation

A shared-session diagnostic moved twenty carets five times through repeated
combining-mark, emoji-family, word and newline text. At 9,600,000 UTF-16 units,
the original samples were 43.36, 44.58, 90.33, 156.64 and 90.86 ms. Each caret
created a fresh `Intl.Segmenter` view of the complete document. The session now
lazily retains one grapheme view and one word view, reused by keyboard navigation
and word selection. Every buffer mapping retires both; disposal clears them too.
The same diagnostic then measured 10.08 ms initially and 0.07–0.09 ms for subsequent
movements. These local measurements isolate shared-session movement, not native
frame latency or an end-to-end large-file budget.

The committed regression verifies twenty selections against Unicode segmentation,
one segmentation call across repeated movement, and fresh geometry-independent
boundaries after typing, undo, redo, remote edits and whole-document replacement.
All four gates pass: 6,739 tests / 40 conditional skips / 148,720 assertions.
Actual native editing regression passes 209 assertions with zero retained
resources. Pinned agent-browser navigation over `e` plus a combining acute accent
lands at UTF-16 column 3 in one Right-arrow movement. Physical native input and
bidi visual-navigation parity remain separate acceptance work.

### Bidi reference comparison and DOM insertion-point geometry

Pinned agent-browser on reference `e4fe5a3bb` confirms that `abc אבג xyz` traverses
the Hebrew run visually: successive Right movements include offsets 4 → 6 → 5
→ 7. The reference retains bidi level and association at run boundaries. The
shared model currently moves by logical grapheme order and drops those selection
attributes; visual bidi navigation is a confirmed implementation gap, not merely
missing physical acceptance. Completing it requires shared selection affinity
through transactions/history plus consistent host caret and navigation geometry.
No vendor code was changed during this investigation.

The comparison also reproduced a separate DOM caret defect at offset 5: using the
next glyph's left edge painted x=175.046875, while the actual collapsed range was
x=182.84375. The renderer now requests the collapsed range instead of assuming
left-to-right glyph geometry. Reference `coordsAtPos` reports x=182.859375 at the
same offset (one browser subpixel apart). Complete caret-visible reference/current
captures `/private/tmp/yore-editor-bidi-caret-{before,after}.png` were inspected:
same text, caret inside the Hebrew run, active line, window chrome and status
column. This correction does not implement visual Left/Right traversal.

All four gates pass: 6,739 tests, 40 conditional skips, 148,720 assertions.

### Shared selection affinity foundation

The existing shared selection contract now carries optional bidi level and caret
association. The persistent selection engine remains the single store: selection
history, document history and remote change mapping retain its metadata. Plain
selections keep their existing shape. Nonempty ranges derive association from
anchor/focus direction; collapsed carets retain the supplied side. Affinity-only
changes advance presentation revisions, and replacement acknowledgments cannot
contradict an observed affinity while matching its text and offsets.

The existing engine encodes bidi levels 0–6 and silently clamps larger values.
The shared boundary explicitly rejects unsupported levels instead. This is a
bounded compatibility surface, not a claim of arbitrary Unicode embedding depth.
No vendor code or runtime dependency changed. Tests cover same-offset side and
level changes, selection history, document undo, multiple carets, directional
ranges, remote mapping, invalid inputs without mutation and acknowledgment
identity. Visual traversal and affinity-aware geometry in both hosts remain to
be connected; no production host currently generates this metadata.

All four gates pass: 6,743 tests / 40 conditional skips / 148,752 assertions.
The actual Metal editing regression also passes 209 assertions with zero retained
resources. These checks validate selection ownership and existing editing behavior,
not visual bidi traversal or physical input acceptance.

### Affinity-aware host caret geometry and focus reacquisition

Both host projections now consume shared caret association. At a bidi boundary,
DOM collapsed ranges can yield two rectangles; their bounding union incorrectly
spans the intervening run. The DOM caret, reveal, navigation origin and caret-bounds
service select the requested insertion point. Native paragraph caret geometry
selects the corresponding leading/trailing run edge, preserving hard-newline
placement. Its bounded paragraph cache retains both sides for each requested
offset before owner eviction. The twenty-block regression confirms both positions
remain available without additional shaping or a larger owner budget.

Native run-edge tests verify actual LTR/RTL shape directions and distinct positions
at both ends of `abc אבג xyz`. A pinned-agent-browser component probe uses the real
DOM surface plus shared session and verifies both sides at offsets 4 and 7 against
the browser's individual collapsed rectangles. Complete captures
`/private/tmp/yore-editor-affinity-{before,after}-side.png` were inspected. These
are explicitly supplied affinity/component probes, not keyboard traversal evidence.
The previously recorded known-good reference remains the navigation baseline.

The integrated native test found a separate real focus bug after the non-activating
input window closed. The original editor's renderer remembered its widget id,
but shared focus belonged elsewhere; `CodeEditor.focus()` bypassed the shared
request and received no new renderer focus observation. It now uses ordinary
widget focus coordination. The test reacquires focus immediately after disposal,
then verifies distinct affinity positions, matching caret/accessibility bounds,
unchanged bytes and exact teardown. Native regression: 17 pass / 0 skip / 3,406
assertions. Real browser Text launch accepts typing without another click, and
Undo restores the fixture. Visual Left/Right traversal remains unfinished.

Final gates all pass: 6,743 tests / 41 conditional skips / 148,792 assertions.
The additional skip is the explicit native run-edge test when its FFI library is
absent. The initial full-suite failure was Console's old renderer-command
expectation; it now verifies the shared focus command. No budgets changed.

### Pinned headless bidi algorithm and worker preparation

The reference's `@codemirror/view 6.43.0` npm metadata identifies source commit
`24f7c9c165318f59291e5534b72a82a42641d193`. Its MIT-licensed `src/bidi.ts` is a
DOM-free ordering/movement module. The intentional new `vendor/editor-bidi`
source recipe fetches that exact file and license with enforced SHA-256 checksums,
compiles the source unchanged, and resolves its selection dependency to the
existing `editor-state` bundle. The already-pinned `@marijn/find-cluster-break
1.0.2` helper is included with its license. Existing vendor bundles and platform
vendor adapters are unchanged. No EditorView or second document store is used.
Two builds produced identical bundle, declarations, licenses and provenance.

`EditorBidiLine` exposes line-relative movement with explicit visual-edge results.
Every-offset rightward traversal matches measured reference output. A complete
reverse walk visits offset 7 twice with opposite affinities, as the reference
does; an initial assumption that reverse traversal simply reverses source offsets
was corrected from that observation. Combining marks and emoji sequences remain
whole. The algorithm has the reference's bounded classification/bracket tables,
not complete Unicode bidi conformance; explicit styled isolates are not inferred.

Ordering belongs off the input thread for large lines. A local direct-ordering
probe measured about 43 ms at 100,000 units before warmup; the new module worker
prepares each requested logical line once for all of its carets. A million-unit
mixed-direction request completes while a main-thread timer advances. Bun worker
tests cover results, visual edges, explicit failure replies and awaited retirement.
Pinned agent-browser verifies the same worker through the real service-worker
path: offset 4 moves to 6 with level 1 / following-run affinity. The worker client,
revision admission, line crossing and ordered session replay remain to be wired;
this is not yet enabled keyboard behavior.

Final validation: all four gates pass, 6,747 tests / 41 conditional skips /
148,819 assertions. The earlier run hit the unchanged Wren semantic timing
comparison (21.2 ms cold versus 36.3 ms edited); isolated rerun passed at
20.5 ms cold versus 11.7 ms edited, then the full suite passed. No timing budgets,
CI flags or skip conditions changed. The new worker is exercised in both Bun and
the browser, but is not yet an owned production editing-session service.

### Owned bidi worker client

`EditorBidiTask` now owns the worker lifetime, one active computation and the
latest queued replacement. Superseded consumers reject immediately, while the
active computation remains tracked until its reply. A worker failure detaches
its handlers and awaits retirement before a replacement worker can start.
Disposal returns one stable promise, rejects outstanding consumers, and waits
for termination. Tagged worker failures, cancellation values and retirement
failures preserve exact identity, including `undefined`.

Replies are checked for cardinality, collapsed in-bounds selections and supported
affinity before admission. Sparse arrays cannot pass validation by skipping a
missing selection. Tests cover a real worker plus controlled stale responses,
deferred termination, synchronous send/termination failures and failed retirement.
The combined bidi tests pass: 12 tests / 59 assertions. This client is not yet
connected to production session input; ordered key/typing replay and revision
admission remain required before enabling visual navigation.

Client validation: all four gates pass; full suite 6,755 pass / 41 conditional
skips / 148,851 assertions. The first full run exceeded the unchanged Wren
all-module worker boot budget (140.6 ms versus 100 ms). Its isolated suite passed
130 tests with a 26.0 ms median, then a fresh full run passed. No budgets, skip
conditions or CI flags changed. These checks establish worker ownership, not
physical keyboard/IME acceptance or production visual-navigation completion.

### Bidi logical-line crossing

The worker can now return a physical line edge with run affinity.
`prepareBidiNavigation` batches current-line movement and neighboring-line edges,
then maps admitted results back to original document offsets. CRLF remains two
unchanged bytes but is crossed atomically; empty lines remain navigation stops.
Selection collapse does not advance an extra character, while Shift retains each
independent anchor. Requests share line text across carets.

The pinned browser driver measured known-good `EditorView.moveByChar` over
`abc\nאבג\n\nx`: rightward offsets from 3 are 7, 6, 5, 4, 8, 9. This confirms that
entering an RTL run at the next logical line requires its visual edge, not simply
that line's source start. Worker tests cover the corresponding CRLF journey,
reverse crossing, multiple carets, empty lines and document edges. This remains a
snapshot calculation awaiting session revision admission and host input ordering;
it is not yet a claim about production keyboard behavior. Browser copy must write
clipboard data during its event, so blanket asynchronous replay of every DOM
input would violate the clipboard contract and is not an acceptable integration.

Browser worker-path verification returns offset 8 / level 1 / association -1
when moving right from offset 3 in the CRLF fixture, followed by awaited worker
disposal. All four gates pass: 6,759 tests / 41 conditional skips / 148,878
assertions. No timing budgets or skip conditions changed.

### Shared-session bidi admission

`TextEditingSession.prepareNavigation` now owns the ordering task and captures
the current semantic revision and accepted replacement identity. Preparation
leaves selection, document bytes and history unchanged. A matching plain arrow
consumes its prepared ranges through the existing `EditingBuffer.select` path;
subsequent typing and Undo therefore use the ordinary shared document owner.
Selection changes reject a pending result; document changes cancel its consumer;
a ready result cannot overwrite a newer revision. Composition preparation is
explicitly rejected, and disposal cancels pending consumers while registering
worker retirement with the existing awaited owner.

This is the session-side integration. Host adapters do not call preparation yet,
so ordinary keyboard dispatch still follows its previous navigation path. The
remaining adapter work must order subsequent typing and preserve browser
clipboard event authorization rather than blanket-defer synchronous clipboard
writes. Six targeted session tests pass, including typing/Undo, overlapping
extended ranges through CRLF, stale admission and close.

The reloaded browser worker path confirms selection remains at offset 4 during
preparation, then moves to offset 6 with level 1 / following-run affinity on the
matching arrow, with unchanged bytes and awaited disposal. All four gates pass:
6,765 tests / 41 conditional skips / 148,893 assertions. This is a synthetic
session probe, not OS-queued or physical keyboard/IME acceptance.

### Ordered input result promises

The existing host input queue now supports `result(attempt)` as well as ordinary
side-effect dispatch. A queued read runs after preceding navigation and before
later input, and resolves with that exact result. Pending geometry retries the
same attempt before effects. Earlier failures reject undelivered result promises
with the original reason, including `undefined`; close rejects them explicitly
while `settled()` still awaits active work. No second input queue or document
owner was introduced.

This is required for browser deferred clipboard data: its read must occur at the
copy event's position in input order, while the OS write must be initiated with
user activation. It does not yet enable deferred browser copy/cut or call shared
navigation preparation from either host. Eight queue tests pass, 31 assertions.

The pinned browser driver also tested the required clipboard capability with a
temporary button: its click initiated `navigator.clipboard.write` with a
`ClipboardItem` whose text Blob resolved 100 ms later. The write promise resolved
successfully, and the temporary probe was removed. This establishes deferred-data
write support in this browser, not copy/cut integration or physical HID evidence.

Validation: actual Metal/SDL editor test passes, 220 assertions with resource
cleanup; all four gates pass, 6,769 tests / 41 conditional skips / 148,908
assertions. No budgets or skip conditions changed.

### Native keyboard uses shared bidi preparation

The mounted toolkit input sink now exposes navigation preparation for its exact
editing session. Native Skia arrow dispatch calls it inside the existing input
queue before mutation; subsequent keys, text and clipboard effects retain FIFO
order. Plain Left/Right and macOS Ctrl-B/Ctrl-F use the shared bidi calculation.
Search/go-to-line fields, composition and modified word/syntax commands keep
their existing routes. Revision changes during geometry retries require a fresh
preparation. A specific shared cancellation error distinguishes obsolete work
from worker failure, including normal disposal while a request is pending.

The actual Metal/SDL regression passes 226 assertions: arrow immediately followed
by typing edits at the visual destination; Undo preserves original bytes;
multiple arrows traverse the Hebrew run; Shift+Right, copy, cut and typing without
intervening waits preserve order; close during navigation retires cleanly. The
clipboard service is controlled in this routing test, not OS clipboard evidence.
Two existing immediate-selection assertions now await the established input
settlement path. No timeout was increased. An all-gallery screenshot run alongside
typecheck exceeded the existing five-second test timeout; the isolated run with
one focused capture passed in 3.18 seconds, and the expanded routing run passed
in 3.16 seconds.

Complete native and known-good browser screenshots were inspected. The same
fixture after two right arrows resolves to offset 5 / level 1 / association 1 in
both paths. Native captures are GPU readback with synthetic keyboard-broker input,
not physical HID or presentation-receipt acceptance. Browser host keyboard
preparation is still not connected; its asynchronous clipboard integration is
next. The shared computation and document owner are the same.

All four gates pass: 6,769 tests / 41 conditional skips / 148,908 assertions.
The first full run hit the unchanged Wren semantic timing comparison (28.0 ms
cold versus 46.4 ms edited); its isolated suite passed at 22.1 ms versus 10.9 ms,
then the fresh full suite passed. No budgets or CI flags changed.

### Browser keyboard and deferred clipboard integration

The DOM code-editor surface now uses the same shared navigation preparation as
native, ordered through `EditorInputQueue`. Geometry is read when each queued key
executes, not when a previous caret still owns the view. Later typing,
composition, selection and focus inputs retain that order. Mounted session and
accepted replacement identity guard replay. Read-only programmatic queries retain
their synchronous path.

Ordinary copy/cut remains a synchronous clipboard-event operation when no input
is pending. With pending input, the event immediately starts a `ClipboardItem`
write whose Blob resolves from an ordered selection read. Cut and later typing
wait for successful write completion; cut also checks the copied revision.
Unavailable deferred clipboard support throws explicitly. Replacing a document
rejects obsolete clipboard data outside the input queue, so it cannot disable
fresh input in the replacement. No empty successful copy is substituted.
Host editing effects retire through the existing environment barrier. Failure
objects shared by a clipboard promise and queue settlement are deduplicated,
preserving a single original failure rather than wrapping it twice.

Pinned agent-browser drove actual Text from line start through six right arrows,
typed `!` at source offset 5, then used Undo to restore `abc אבג xyz`. The complete
screenshot matches the known-good reference's text, insertion point, active row,
window chrome, status counts and desktop. The console was empty.

Controlled real-DOM component probes additionally verified:
- Delayed navigation followed by cut and typing starts exactly one clipboard
  write during the event; reads `אב` after the arrow; changes no bytes before
  write completion; then produces `abc Xג xyz`.
- Rejected write preserves original bytes, cancels later queued typing, and
  returns the same failure object from input settlement and exactly one retired
  operation.
- Close during an actual worker request removes all component DOM and awaits
  retirement without mistaking expected navigation cancellation for failure.
- Whole-document replacement rejects obsolete clipboard data, drops old queued
  typing, and accepts fresh `Z` input in `replacement` (yielding `replZacement`).

These probes use synthetic DOM events and a controlled clipboard service; the
separate successful user-gesture ClipboardItem probe establishes browser API
support. They do not establish physical keyboard or IME acceptance.

All four gates pass: 6,769 tests / 41 conditional skips / 148,908 assertions.
A separate driver-generated Meta-C/Meta-V clipboard journey did **not** verify:
the document remained unchanged. Capture-phase instrumentation saw keydowns but
no copy/paste events. The same probe on known-good `e4fe5a3bb` recorded 312
keydown events (initial KeyC followed by repeated NumpadMultiply `*`) and no
clipboard events. This observation does not establish an editor regression or a
successful OS clipboard journey. The probe listeners and debug flag were removed;
no application fallback was added to manufacture success. Controlled copy/cut
ordering and the successful user-gesture deferred-write probe remain the evidence
for this change, separate from physical/OS acceptance.

### Queued browser pointer geometry and drag ownership

A controlled browser repro exposed a stale hit-test after asynchronous input:
from `abc אבג xyz`, an arrow and queued newline changed the document to
`abc אב\nג xyz`, but a click accepted while navigation was pending retained old
offset 11. A fresh click at the same point returned offset 6. DOM pointer-down
and drag hit-testing now execute inside the existing input queue against current
geometry. The corrected queued and fresh clicks both resolve to offset 6.

Earlier queued typing/navigation also used to release a newer physical pointer
gesture. The DOM adapter now records pointer gesture generations on accepted
input, so only input belonging to the current gesture can cancel that drag.
After the preceding arrow/newline settle, the held gesture extends from offset 6
to 0. Pointer-cancel click-count reset also executes in input order.

The browser-only regression probe is committed at
`docs/repros/editor-queued-pointer.mjs`. Run both paths through pinned agent-browser:

```sh
bunx agent-browser --session text-25n-after eval '(async()=>{const {probeEditorQueuedPointer}=await import("/docs/repros/editor-queued-pointer.mjs");return {click:await probeEditorQueuedPointer(),drag:await probeEditorQueuedPointer(true)}})()'
```

The probe mounts the actual DOM surface and shared session, delays actual worker
preparation, dispatches synthetic pointer/input events, asserts resulting bytes
and selections, removes its temporary component and awaits retirement. Pointer
capture is controlled, so this is not physical HID evidence. Both paths pass.

The full real-Text screenshot comparison also exposes a **separate unresolved
bidi pointer-edge gap**. For a click at x=560/y=123 beyond the Hebrew first-line
text, known-good reports line 1 / column 5 (offset 4) with the caret at the visual
right edge. Current reports column 7 (offset 6) and paints it at the opposite
edge. This is not visual parity. The queued-hit fix establishes consistency with
fresh current geometry, not correct run-edge affinity. The committed probe
therefore asserts same-row placement and queued/fresh consistency rather than
enshrining offset 6 as the final expected behavior. Shared pointer affinity and
visual-edge selection remain required next work.

All four gates pass: 6,769 tests / 41 conditional skips / 148,908 assertions.
No timing budgets or skip conditions changed. Screenshots:
`/private/tmp/yore-pointer-order-reference.png` and
`/private/tmp/yore-pointer-order-current.png`, both inspected in full.

### Pointer run affinity correction

The preceding unresolved Hebrew edge case now has shared run preparation and
host geometry refinement. The existing bidi worker returns the directional runs
on either side of a candidate insertion point, without changing selection. Both
DOM and Skia binary-search measured caret geometry inside those runs, snap the
result to a grapheme boundary and retain its bidi level and measured association.
Fold placeholders and inline hints preserve their atomic source mapping.
Document replacement and disposal invalidate pending preparation; asynchronous
pointer work uses the existing ordered input and awaited retirement owners.

The committed `docs/repros/editor-queued-pointer.mjs` now exercises this path:
queued and fresh clicks both select offset 4, and the queued drag retains anchor
4 while extending to offset 0. The actual Metal test clicks beyond the Hebrew
first line, checks offset 4 and its physical caret coordinate, then verifies
typing and undo. It passes 230 assertions in 3.42 seconds with the existing test
budget. Two double/triple-click assertions now await the existing input/layout
completion tick. Shared tests cover adjacent run bounds, unchanged selection,
document-edit cancellation and awaited close. These are synthetic pointer tests,
not physical HID or IME acceptance. Broader mixed-script/wrapping coverage remains
part of the editor audit.

All four repository gates pass for this correction: 6,774 tests passed, 41
conditional skips, zero failures and 148,919 assertions. Complete screenshots
`/private/tmp/yore-pointer-affinity-current.png` and
`/private/tmp/yore-pointer-order-reference.png` were inspected: both show line 1,
column 5 with the caret at the Hebrew run's right edge. Existing bidi algorithm
limits and physical/native network acceptance gaps remain unchanged.

### Soft-wrap pointer affinity

A broader browser probe found 18 incorrect hits near wrapped row ends. The
insertion offset at a soft wrap has a preceding-row and following-row caret;
searching only its forward geometry selected the preceding character instead.
The shared pointer search now measures the backward caret of the nearest
candidate below the pointer and retains that association after grapheme snapping.
It does not double the geometry reads at every search step: the existing
million-unit test remains below 30 reads without changing its bound.

`docs/repros/editor-pointer-geometry.mjs` mounts the real DOM surface and shared
session, waits for fonts, and compares pointer results with exhaustive measured
grapheme-boundary geometry for small fixtures. All 308 checks pass across six
fixtures: Hebrew, Arabic, embedded numbers, combining marks/emoji, wrapped Latin,
and wrapped mixed-direction text. It throws on mismatch and awaits disposal.
These synthetic samples are not comprehensive Unicode or physical-input proof.

The native Metal journey now locates an actual soft-wrap boundary, checks both
caret sides, then clicks its preceding-row edge. It passes 234 assertions in
3.76 seconds under the unchanged timeout. Full Text window screenshots from
current and known-good were inspected: both show the same two visual rows,
column 50, and the caret after `ten` on the first row. Captures are
`/private/tmp/yore-pointer-wrap-after.png` and
`/private/tmp/yore-pointer-wrap-reference.png`; caret blink was frozen for capture.

The full suite passes 6,775 tests, with 41 conditional skips and 148,921 assertions.

### Wrapped keyboard comparison

`docs/repros/editor-wrapped-navigation.mjs` compares the shared DOM editor's
actual queued key input with `EditorView.moveByChar` from the unchanged preserved
CodeMirror bundle. Both views receive matching widths, fonts and wrapping.
For each grapheme boundary in Latin, Hebrew, Arabic and emoji/combining-mark
wrapped fixtures, it moves left and right four times, both with and without
Shift, retaining the returned affinity between moves. All 4,176 resulting
offsets and selection anchors match. This establishes parity for those fixtures;
it does not claim exhaustive Unicode or physical keyboard acceptance. The probe
throws on mismatch and awaits session retirement.

The actual Text app also matched known-good ArrowRight from the preceding-row
wrap caret: column 50 became column 51. An initial apparent mismatch was a probe
focus artifact: its temporary textarea had been removed without returning focus
to Text. Both geometry and navigation probes now restore the previous connected
focus target after cleanup. No production keyboard workaround was needed.

All four gates pass. The first full run hit unchanged Wren timing assertions
(all-module worker boot 104 ms against 100 ms; edited highlights 75 ms against
60 ms). The isolated 148-test rerun passed, measuring 26 ms and 4.2 ms respectively;
the full rerun passed 6,775 tests / 41 conditional skips / 148,921 assertions in
31.76 seconds. Budgets and skip conditions were not changed.

### Explicit missing native collaboration transport

The native WebRTC dependency remains unimplemented, but its failure no longer
claims a network firewall. The platform probe distinguishes an absent
`RTCPeerConnection` service (`rtcpc-unavailable`) from a present constructor that
fails. Shared YoreNet stops retrying an absent service and rejects with
`webrtc-unavailable`: “YoreNet is not supported by this host yet.” Connectivity
failures also avoid claiming UDP blocking without evidence.

An actual native Bun call to `ensureOnline()` rejects with that code and leaves
the network offline. Tests verify concurrent connection waiters receive the
same failure object, retry settles, and absent versus failing constructors stay
distinct. The real browser still constructs WebRTC and gathers host candidates;
a probe with no STUN servers ends in an ordinary timeout, not “unsupported.”
No relay or collaboration room was joined. This makes the limitation explicit;
it does not satisfy the native/browser multiuser journey or introduce a substitute
transport.

All four gates pass for this correction: 6,777 tests / 41 conditional skips /
148,930 assertions. The refreshed master epic remains open; its later native
service milestones must be reconciled before final editor acceptance.

### Main integration through `acd6ffbe3`

Merged 24 newer main commits, including native speech/audio, Gecko, BusyBox and
terminal search, into the editing branch. The one conflict was native desktop
input routing: retained editing focus/IME delivery and main's screensaver input
shield. Imported vendor files remain exactly main's content; whitespace in its
vendor patch artifacts was not reformatted.

Rebuilt the FFI using the verified Skia and SDL caches with the repository recipe.
The native Text suites pass against that library: three tests / 248 assertions,
covering editing/selection/composition/undo, file open/edit/save/close/reopen with
rename/move and inode identity, and fresh-process draft restoration/promotion.
They use the named isolated test profile and natural shutdown. This remains
synthetic/OS-queued evidence rather than physical HID/IME acceptance.

The first full integration suite hit the unchanged Wren diagnostic edit budget
(148.7 ms against 120 ms) while native compilation was running. Its isolated
20-test rerun passed, with the measured edit at 11.4 ms. No budget or test condition
changed. Later merged services, including native speech, now need their Text
application journeys checked rather than being assumed unavailable from the
older inventory entries.

All four gates pass on the integrated tree. The full rerun passes 6,902 tests /
45 conditional skips / 150,369 assertions in 49.96 seconds. Code inspection
identified a required follow-up: merged `createVoice().dispose()` is asynchronous,
while Text's `onQuit()` still invokes it without awaiting. Desktop speech-session
retirement does not by itself prove that an individual Text quit waits correctly.

### Text speech and graceful application retirement

Text now awaits its owned voice disposal after flushing saves, using the same
cleanup discipline as its sharing owner. A speech failure does not skip sharing,
awareness or lifecycle-subscription retirement; a single failure keeps its exact
identity, and multiple cleanup failures remain aggregated.

The real native Speak/quit test exposed a shared registry issue: `quitApp()` could
return successfully while `onQuit()` was still running, and a deferred
window-unregistration callback could retire the record before the graceful quit
owned it. Graceful quit now retains that record through the lifecycle receipt,
then sweeps its remaining resources. Runtime disposal joins the same receipt
instead of invoking the hook twice. Close notifications defer to an active quit.
Unit tests cover a pending hook, both an Error and an undefined rejection,
resource cleanup and concurrent desktop disposal.

`scripts/native/text-speech.test.ts` exercises the actual Text document menu,
worker synthesis and muted SDL playback in fresh isolated native processes. A
controlled voice-disposal gate proves pending cleanup; successful and failing
disposal cases both retire sharing and native/audio resources, preserve document
bytes and inode, and exit naturally. Failure is checked by identity. Menu dispatch
and disposal are controlled test input, not physical listening or HID acceptance.
Standalone last-window close and failure behavior outside `quitApp()` still need
their own speech journey; this evidence is specifically graceful application quit.

Broader native draft validation then exposed a second save after successful
document close. The temporary Open-dialog fixture is a draft: its close policy
flushes and deletes it, but a retained closed window was still enumerated by
Text's quit hook. `flushSave` now awaits any already accepted save receipt for a
closed owner without issuing another write to its deleted inode. This does not
catch or suppress a filesystem failure. Opt-in tracing remains available through
`yore.text.lifecycleDebug` (native test switch `YORE_TEXT_LIFECYCLE_DEBUG=1`),
covering save admission/completion/failure, close and quit without document bytes.

The corrected native speech/file/draft suite passes all three tests (18 parent
assertions plus child-process assertions), including both speech disposal outcomes,
in 16.44 seconds. The browser's actual Text input also completes edit → awaited
quit → reopen with exact Unicode bytes and the same inode. The complete reopened
window was inspected at `/private/tmp/yore-text-quit-browser.png`.
The matching known-good saved-file quit/reopen also passed; its complete window
was inspected at `/private/tmp/yore-text-quit-reference.png` with matching title,
Unicode content and status counts.

All four gates pass: 6,904 tests / 45 conditional skips / 150,387 assertions.
The new conditional native speech suite is run separately with the GPU environment,
alongside the existing native Text file/draft suites; the configured `bun run test`
command has an explicit native-file list. Earlier full runs hit unchanged timing
checks (Wren prelude boot 151.5/100 ms, Wrench indexing 171.3/50 ms and all-module
worker boot 120.7/100 ms). Isolated runs passed at 27.8, 3.4 and 30.8 ms; the final
full confirmation passed in 53.24 seconds. No performance or timeout budget changed.

### Speech ownership during direct document close

The accepted document-close policy now awaits speech retirement when closing the
speaking document or the last open Text window. It retires that window's sharing
binding even if speech cleanup fails. A retained voice receipt also prevents a
new Speak command from racing a pending retirement, and an app quit joins the
same receipt. Closing a different document leaves the active voice alone.

The registry now propagates close-policy rejections to `quitApp()` callers rather
than logging them and resolving successfully. Rejection keeps the window and app
available; a false close decision remains cancellation. Tests cover exact Error
and undefined failure identity and verify no application quit hook runs after a
failed window close.

The native speech suite has five isolated phases: successful/failed Quit,
successful/failed direct close, and closing a different window while speech is
owned by the original. All pass with real worker synthesis and muted SDL audio,
controlled retirement gates, preserved document bytes/inode and zero resources.
Together with native file/draft journeys, three tests pass with 24 parent
assertions plus child assertions in 20.95 seconds. This closes the standalone
speech-close evidence gap recorded above; physical listening/input remain separate.

All four gates pass: 6,905 tests / 45 conditional skips / 150,393 assertions,
with the full suite completing in 28.10 seconds. Budgets remain unchanged.

## Native Text Voice menu verification

The native speech journey now selects **Elf** through Text's actual shared Voice
menu action instead of relying only on a seeded engine preference. It checks
that exactly one radio item is current, Speak forwards `sam-elf` to the real
voice, SDL receives synthesized audio, and a newly opened storage handle reads
the selected preference after awaited desktop disposal. All five close/quit
phases pass, including failed disposal and closing a different document.

The targeted GPU/audio suite passes (one parent test, ten parent assertions,
five isolated child journeys; 5.58 seconds). Menu actions are invoked
programmatically and playback is muted; this is not physical menu interaction
or listening acceptance.

All four repository gates pass for this extension: 6,905 tests, 45 conditional
skips, zero failures and 150,393 assertions in the final full run (49.19 seconds).
The first full run failed the existing Wren all-module worker boot budget
(102.9 ms against 100 ms); the isolated test passed at 34.5 ms and the full
rerun passed at 98.6 ms. No budget, fixture or skip was changed. The native
speech suite is run separately from the configured full suite.

## Browser offscreen navigation geometry

`docs/repros/editor-long-line-navigation.mjs` reproduces End on a real DOM
editor containing a single unwrapped line. Initially, 10,000 ASCII characters
required 30,134 Range geometry reads and 4,684.73 ms in one sample. The host
eagerly calculated six navigation targets and scanned every grapheme when
resolving an offscreen row. Computing only the requested target reduced that
to 10,049 reads / 1,590.35 ms, leaving the expensive scan.

The final change asks the existing bidi worker for complete logical-line run
coverage. The owned task validates contiguous coverage, directional levels and
empty-line representation; partial or overlapping replies fail explicitly.
The shared session still admits results against document/replacement ownership
and applies no selection during preparation. The DOM host uses those runs in
the existing binary geometry search for queued offscreen targets. Its cache
retains all targets of one multi-caret input across retries, with a bounded
entry count proportional to the selection count. Hover and composition retain
the existing synchronous fallback.

An initial experiment mistakenly reused the nearby-run pointer query for full
row search. That shortcut was removed before publication; a complete worker
query and coverage validation replaced it. It also exposed why retaining only
one paragraph result could starve input with carets on different lines.

The corrected 10,000-character browser sample uses 86 reads / 52.38 ms. The
probe asserts an unchanged maximum of 256 reads and exact resulting selection.
Forty simultaneous carets on mixed Hebrew/Arabic/number/Latin lines reach all
forty expected ends, including offscreen rows (49,259 reads / 257.02 ms). That
case exposes repeated geometry work during retries: completion is verified,
but the larger multi-caret performance audit remains open. These are diagnostic
samples, not statistical latency or physical HID claims.

Existing pointer geometry and wrapped Unicode comparisons pass (308 and 4,176
checks). Native Metal editing passes 234 assertions, including directional
pointer geometry, typing, undo, composition and zero-resource disposal. Complete
current/reference Text screenshots preserve the saved Unicode fixture, title
and status. The final capture aligns the window position with the reference.

Final gates for complete-run preparation: lint, formatting and typecheck pass;
the full suite passes 6,906 tests / 45 conditional skips / 150,399 assertions
in 30.19 seconds. The native Metal suite runs separately. No existing budget
or skip condition was changed.

## Reusing geometry during one queued multi-caret command

A queued key now retains completed caret and hit measurements only for its own
lifetime. Each retry compares the editing revision, renderer revision, viewport
scroll/size, text bounds and four samples of the projective presentation plane.
A mismatch discards the measurements; every renderer update and font-load
completion also invalidates them. Failed or pending measurements are never
cached. The shared key policy continues to choose which targets are read.

The same forty-caret mixed-script End probe drops from 49,259 geometry reads
to 3,917. Individual elapsed samples changed from 257.02 ms to 244.39 ms, so
this reduces repeated DOM work without establishing a comparable latency gain.
Worker round trips and other costs remain in the larger performance audit.

The new pending-resize probe uses a 70-pixel-high surface to force offscreen
preparation. During the second preparation it changes width from 600 to 220
pixels. Its three resulting offsets (22, 287, 552) match an independently
created editor at the final width. An initial taller fixture never reached
preparation; it was corrected, and the probe now rejects that unexercised case.
Input and resizing in these probes are synthetic.

Two full-suite attempts during this change failed existing Wren timing gates:
the first passed 6,904 tests with two boot-budget failures; the second passed
6,903 with those boot checks and the incremental-token timing comparison
failing. A read-only CPU snapshot showed substantial concurrent virtualization
and compiler activity; no unrelated process was changed. The final isolated
run passed all 141 tests across the three affected suites: prelude worker
22.7 ms, all-module boot 28.0 ms (both against 100 ms), and token edit
12.9 ms versus 22.4 ms cold. No budget, CI flag or skip was changed.

The final full run passes 6,906 tests / 45 conditional skips / 150,399
assertions in 46.16 seconds. All four gates pass. The pending-resize probe was
also rerun without manually refreshing the surface; natural DOM layout and
observer handling produce the same offsets as the fresh final-width editor.

## Atomic edit batches before and after mounting

The contract audit found that detached `CodeEditor.applyEdits` used a separate
string-splicing policy. A column beyond line 1 could insert into the next line;
coincident insertions reversed their input order; overlapping edits could
silently rewrite bytes instead of rejecting the batch. The mounted buffer
already clamped columns to the line and rejected overlaps. Reproductions failed
on the detached path before the correction.

Both paths now resolve and validate edit batches through one contract helper.
The mounted path retains its indexed line lookup. The detached lookup follows
the same CRLF-column rule and assembles validated original-coordinate chunks
in insertion order. Invalid, reversed, overlapping and fractional/non-finite
coordinates fail before document mutation; negative/out-of-range integer
coordinates retain the existing clamping policy.

Focused shared/widget tests pass (60 tests, 297 assertions). Native Metal
coverage invokes the mounted public `applyEdits` API, verifies same-position
insertion order and CRLF preservation, rejects overlaps without changing
document/history, and undoes the entire named batch in one step. The native
suite passes 240 assertions. These are programmatic commands, not physical
keyboard acceptance.

The first full run passed 6,907 tests and failed the existing Wren highlight
edit-time gate (160.6 ms against 60 ms). Its isolated 18-test suite then passed
with a 4.2 ms edit time. The final native rerun, retaining the prior disposal
fixture after the new batch checks, passes all 240 assertions in 3.49 seconds.
No timing limit or skip condition was changed.

Final mount-state review also found detached `applyEdits` updated its private
value but not the retained mount snapshot. It now uses the widget's existing
state setter. The regression checks that snapshot, and the native fixture now
constructs its original document using a pre-mount edit before exercising the
existing editing journey.

Final verification passes all four gates: 6,908 tests / 45 conditional skips /
150,431 assertions (30.63 seconds). The revised pre-mount native fixture passes
240 assertions in 3.40 seconds. Pinned agent-browser confirms the exact browser
contract difference: on reference `e4fe5a3bb`, editing line 1 column 99 of
`a\r\nb` yields getter `a\r\nb!` but mount snapshot `a\r\nb`; the current
branch returns `a!\r\nb` in both. This browser check exercises the command and
snapshot in the real service-worker runtime; it is not a physical input claim.

## Retained observations across editor owner transfer

The widget-level observation audit found that CodeEditor's document and moved-
breakpoint callbacks updated only its private state. Direct renderer observation
could leave the retained snapshot stale; the shared editing owner already
retained document changes, but did not similarly retain moved breakpoints.
CodeEditor now accepts observations through a protected widget-kernel content
update that emits no replacement patch, matching the existing control-
observation ownership pattern. Document reads also keep the retained copy
consistent. Authored configuration still uses the normal patching setter.

The unit regression transfers the same live widget between mounted roots,
checks document and breakpoint snapshots, verifies no observation echo patch,
and rejects late events from the old owner. It deliberately uses reparenting:
a disposed widget cannot be remounted. The native renderer test applies a
CRLF insertion, transfers the widget between two actual window owners, reads
the destination's editing surface, closes the old owner, and awaits disposal
to zero native resources. The final eight-assertion test also checks the
destination owner's breakpoint offset range (15–21); it passes in 530 ms. This conditional suite
is invoked separately from the configured full suite. It does not claim
physical input or preservation of undo history across owner replacement.

Validation first caught a TypeScript ownership error in a direct assignment to
read-only content; the protected observation method corrected it, and the
complete typecheck passes. A subsequent full run failed the existing Wren
all-module startup budget at 136.6 ms (100 ms limit); isolation passed at
59.4 ms. The next full run failed the existing relative semantic-token timing
comparison; its isolated nine-test suite passed at 12.0 ms edited versus
22.5 ms cold. Neither budget nor skip conditions were changed.

Final confirmation passes all four gates: 6,909 tests / 45 conditional skips /
150,435 assertions in 30.42 seconds. The native transfer test passes separately
with eight assertions and zero retained native resources.

## Native Text export audit

The existing `pdfFromText` vendor adapter runs under Bun without a DOM; no vendor
changes or new export engine are needed for this path. The native Text journey
now invokes the actual document title-menu Markdown and PDF actions, commits
each real native save picker through programmatic pointer samples, and reads
the resulting VFS files. Markdown must equal the edited source including CRLF
and tabs. PDF must have its header and EOF marker and contain the edited text.
The source inode and live buffer must remain unchanged. A fresh desktop process
then reads both exports again, alongside reopening the original document.

This establishes the shared export/save/storage path, not physical mouse
acceptance, PDF visual correctness, or Unicode font coverage. The PDF fixture
is ASCII, and the pre-existing Courier exporter has not been changed.

## Export picker ownership and early-close follow-up

A native regression reproduced an orphaned Export picker after Text quit.
`runExport` passed the source window to overwrite/error dialogs but omitted it
from `pickPath`. Passing the same `parent: win` makes the picker a document sheet.
The native journey now verifies that a fully presented export picker disappears
on source quit and its pending export resolves without writing. The browser
journey also resolves on quit with no document/dialog windows left. Full settled
reference/current screenshots were inspected at
`/private/tmp/yore-export-owned-{before,after}.png`: navigation tree, toolbar,
file grid, filename, Cancel and Export controls remain present; presentation
changes from screen modal to source-owned sheet.

An earlier quit during sheet presentation exposed a separate shared mount race:
`Window mount ownership became stale`. Widget `whenReady()` precedes completion
of presentation. The passing journey waits for presentation as its other picker
steps do; it does not prove early-close correctness. The failure is recorded in
`/private/tmp/yore-export-close-after.log` and remains required follow-up.

### Early export-sheet cancellation

The early-close reproduction now passes without the 500 ms presentation wait.
The mount/presentation boundary identifies source retirement with an exact
`SheetOwnerRetired` value carrying its owner. Dialogs interpret only that
matching cancellation as Cancel, after mount rollback. A renderer failure or
aggregate containing cleanup failure remains a rejection. A deterministic
shared mount test holds presentation pending, disposes the owner, and verifies
root/registration cleanup, skipped setup, and exact injected failure identity.
The native test quits with the export sheet still opening in both edit and
fresh-process reopen phases; the pending export settles and resources reach
zero. Earlier failure logs above retain provenance, not a current open defect.

## Pure keyboard command comparison

`editor-command-parity.test.ts` runs the unchanged former browser bundle's
actual commands against the shared session for macOS Control-O (split line),
Control-T (transpose), and Control-L (select line). The 1,008 comparisons cover
empty/ASCII/multiline text, emoji graphemes and combining marks, forward and
reverse selections, read-only state, multiple carets, and primary-range identity.
Caret positions are valid grapheme boundaries. All compared documents and
selection sets match. This is command-model evidence, not physical key delivery,
DOM geometry, CRLF normalization parity, or a claim that the entire keymap is
covered. The unchanged legacy bundle is only a test oracle; production keeps
the shared TypeScript editing owner.

## Reuse caret geometry inside keyboard hit tests

The per-command caret cache now reaches the internal row search and directional
hit tester, which previously reread the same insertion rectangles. Its existing
document/render/scroll/resize/projection invalidation remains unchanged; pointer
input outside that command still uses uncached geometry. The 40-caret mixed-script
fixture fell from 3,675 warm Range reads to 1,607, and 10,000-character End from
86 to 52. Five baseline timings were 80.75/47.58/47.41/48.66/48.43 ms; five changed
timings were 64.15/42.66/45.48/36.66/39.55 ms. These are local samples, not a
universal latency guarantee. Pending-resize results still match fresh geometry
(22, 287, 552). The multicursor diagnostic now enforces at most 2,500 reads.

A bounded shared bidi-run cache was tested and discarded: it reduced 40 worker
requests to one but did not improve measured latency. No such cache remains in
production. The retained change reuses already-owned per-command measurements.

## Shared editor accessibility name

CodeEditor now authors its default “Text editor” label in shared widget
semantics. Native previously published an empty name for an unlabelled editor,
while the browser hardcoded its own default. DOM semantic patches now target
the editor's editable textarea instead of its wrapper, so authored labels and
descriptions reach the actual accessible text control. Ordinary input routing
and focus targets are unchanged.

The real browser textarea was checked after changing the live widget label to
“Document source”. The native AppKit probe now queries `accessibilityLabel` for
both the default name and the changed authored name; its suite passes 2,227
assertions. This establishes naming parity for the focused editing service, not
complete tree discovery or a physical VoiceOver journey.

## Actual macOS clipboard path

`text-clipboard.test.ts` is an explicit opt-in native Metal/SDL test using the
real system clipboard rather than a substituted service. It drives editor
shortcuts programmatically and verifies Unicode/combining marks/emoji/RTL,
CRLF, tabs, copy without mutation, cut/paste, undo and read-only rejection. The
AppKit test helper snapshots every advertised pasteboard item's data before
editing and restores only while the pasteboard change count remains owned by
the test. A later external clipboard change is left untouched and reported as
a failed restoration assertion. Clipboard contents are never logged.

Run separately with the documented native library/profile variables plus
`YORE_NATIVE_CLIPBOARD_TESTS=1`. Without the opt-in this test is conditionally
skipped; it is not included in the package's explicit native test list. It
proves the SDL/macOS clipboard and editor integration, not physical keyboard
input, inter-application paste UX, clipboard-manager behavior or rich formats.

The first restoration audit exposed a test-side ownership mistake: read-only
Cut still copied text, and its write was misclassified as external, leaving
the fixture on the clipboard. Prior clipboard content from that run could not
be recovered. The test now flushes the authored read-only state, checks the
pasteboard change count, and accounts for synchronous shortcut writes even if
that assertion fails. Native read-only document Cut/Paste now return before
calling clipboard services; search and go-to-line fields remain editable.

Read-only regression validation also uses a controlled native clipboard service:
Cut/Paste on the document perform zero service calls, Copy remains available,
and the search field accepts Paste while the document stays unchanged. The
complete native editor suite passes 247 assertions. This separates effective
field editability from the document's read-only flag.

## Code-editor merge integration — 2026-10-06

The user authorized merging code-editor PR #1400 before the separate rich-text
stack. Integrated main `ce730cbcb421305920913e3fb743508dec6baae9`, preserving its
private widget capabilities, live Menu API, Wren type annotations, TypeScript
language, context completions, insertable type hints and floating paragraph wraps.
The retired mounted CodeMirror adapter remains retired; the shared session now
consumes those newer completion/hint contracts in both DOM and Skia projections.
No incidental changes were made to `sdk/platform/vendors/`.

Context suggestions accept app-provided insertion text and retain ordinary scope
completion outside their active position. Fluent setter calls resolve their return
type. Writable hints validate the current document and annotation before creating
one undoable edit; read-only or stale requests cannot mutate it. TypeScript uses
the already-vendored JavaScript parser's TypeScript dialect. Wren's `record`, `of`
and `or` styling follows the contextual rules added on main.

The new live Menu projection had discarded asynchronous action return values.
Native Open, Duplicate and Export journeys caught the regression: selected files
were not mounted and exports were not written when their action appeared complete.
The host menu action now retains and awaits handler promises; document actions
return their actual work. A test covers pending handlers and exact failure identity.
The native tests use the new live menu projection, not the removed title-menu API.
Text speech verification likewise uses main's Voice properties with a test-side
proxy that preserves the actual voice receiver.

Validation on this integration tree:

- Focused syntax/completion/annotation/menu tests: 39 passed, 381 assertions.
- Native Metal editor plus real file/draft journeys: 3 passed, 261 assertions;
  native Text Speak/close/quit: 1 passed, 10 parent assertions. The fresh library
  was built with the repository recipe at
  `/private/tmp/yore-text-merge-native/libyore-skia.dylib` against the existing
  verified Skia and SDL caches. Native input is programmatic, not physical HID
  or human IME/VoiceOver acceptance.
- Complete pinned-agent-browser screenshots compare the same Wren document
  against known-good `e4fe5a3bb`; the document window was aligned at (120,80).
  Syntax, layout and status counts match. Browser keyboard insertion persisted
  to the real file and Undo restored the original source.
- Lint, format and typecheck passed. The full local suite recorded 9,712 passed,
  45 conditional skips and 3 failures: two existing Wren worker boot budgets
  and a Help-example timeout. The latter passes in isolation (21 tests,
  43 assertions). These results are not a green full-suite claim.
- An isolated current-main checkout with the same installed dependencies recorded
  9,434 passed, 35 skips and 3 failures: the same two worker boot budgets plus
  semantic-token timing. Main's full-run prelude worker median was 139.8 ms
  against 100 ms; importing all bindings was 271.3 ms against 100 ms. Its isolated
  boot tests also fail. No budget, timeout, test runner parallelism or CI flag
  was changed. Local visibility indexing brought forward from the rich stack
  preserves declaration order and scope boundaries (2 tests, 1,074 assertions).

The master epic stays open. Rich text/Page, physical input/accessibility acceptance,
remaining large-document work, native WebRTC collaboration and the previously
recorded locked-console presentation limitation remain separate outstanding work.

A final native hint check double-clicks the shaped type-hint glyphs, verifies the
inserted annotation and undoes it (editor test: 249 assertions). This is native
geometry plus synthetic pointer input, not a physical mouse acceptance claim.

The final pre-push full-suite run records **9,714 passed, 45 conditional skips,
2 failures, 208,993 assertions**. Only the two worker-startup budget failures
reproduced on current main remain; the Help-example test passes in this full run.
The full-suite budget failures are still recorded as failures.

The final type-name color correction preserves main's TypeScript `typeName`
category in the shared highlighter. Its full four-gate rerun has lint, format
and typecheck passing; tests again record 9,714 passes, 45 conditional skips and
only the same two baseline worker-startup budget failures (208,992 assertions).

Main advanced to `8e1e1dd26` during the merge wait. Its Filer follow-up observes
rejected asynchronous Menu clicks, overlapping the completion-retention fix above.
Both contracts are retained: host menu actions return their original completion,
wait for all handlers and preserve failure identity, and observe rejection for
unawaited UI clicks. Both tests pass (Menu suite: 12 tests, 50 assertions). This
integration includes main's other changes without modifying their vendor artifacts.

The latest-main full run records 9,718 passes, 46 conditional skips and four
unchanged timing-budget failures: the two worker boots, document-highlight edit
latency and Bill Splitter completion latency. The latter two pass as targeted
checks on both the editor branch and exact main `8e1e1dd26` (2 tests, 18
assertions on each); they remain recorded full-run failures. Native draft/file
journeys pass with the full-suite load stopped (2 tests, 14 parent assertions,
23.03 seconds combined); the earlier concurrent draft run exceeded its unchanged
30-second test deadline. No timing limit or runner setting was raised.

An additional Menu regression test covers synchronous failure after an earlier
handler admitted asynchronous work: completion still waits for that work and
returns the original failure object. The focused Menu suite passes 13 tests /
53 assertions, including main's rejection-observation test.


## Shared editor chrome (#1516)

CodeEditor now owns find/replace, go-to-line, completion, signature help and data
tips as ordinary toolkit widgets. `EditorChrome` is the closed renderer
observation: accepted session state, summarized search results and measured
screen-space caret/pane rectangles. DOM and Skia retain document layout, gutters,
selection, syntax and annotation painting; neither constructs popup controls.

Find/replace uses two independent Inputs, three Checkboxes and Buttons. Their
IME, clipboard and undo follow the ordinary Input route. The document session
retains search/replacement policy and receives committed field values; its nested
search and go-to-line TextEditingSessions are gone. A go-to-line revision rejects
submissions from a replaced panel. Completion filtering and acceptance remain in
the session, projected through ListView with documentation. Signature and data-tip
content use Text and Button in pane-bounded Popovers. Hover debounce belongs to
the widget and preserves pointer travel into a tip's action.

Popover accepts a screen-space boundary and can follow a new anchor without
remounting. It intersects the pane with the desktop viewport. CodeEditor closes
its floating roots when detached or disposed. Skia classifies Popover roots as
floating surfaces so its desktop input router delivers pointer events to them.
Accessibility relationships are widget IDs; the DOM adapter resolves native
peers privately, including the editor-to-overlay shadow boundary.

Verification uses targeted editing/chrome/overlay tests and the lint, formatting
and typecheck gates, not a full suite. Real agent-browser journeys compare the
DOM and canvas Scribe editors with origin/main. Wrench's Code tab and Slide's
button-script dialog are exercised in DOM mode. Canvas launch of both apps is
blocked on origin/main and this branch by the same vector-canvas admission gap;
this change does not add an admission exception.
