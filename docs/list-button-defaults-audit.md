# List and button defaults audit

Reference: `dafecfce5`. Scope: production TypeScript under `apps/`, `sdk/`, and `shell/`, plus every shipped `.wap` and `.wrench` project. Generated bindings, documentation examples, and test fixtures were excluded from construction-site counts.

## Lists

All 25 TypeScript `ListView` construction sites were inspected. Four already specify a border. The other 21 now explicitly keep their existing borderless appearance. There are no subclasses or aliased constructor uses. The three authored Wrench lists are Telnet (uses the new border), Tasks and Porthole (explicitly borderless).

| Construction site | Result |
| --- | --- |
| `apps/beacon/view.ts:804` | Explicit `noBorder()` preserves embedded layout |
| `apps/help/view.ts:445` | Explicit `noBorder()` preserves embedded layout |
| `apps/help/view.ts:522` | Explicit `noBorder()` preserves embedded layout |
| `apps/installer/view.ts:227` | Explicit `noBorder()` preserves embedded layout |
| `apps/settings-packages/view.ts:211` | Explicit `noBorder()` preserves embedded layout |
| `apps/omnia/view.ts:214` | Explicit `noBorder()` preserves embedded layout |
| `apps/terminal/remote-picker.ts:104` | Keep existing explicit border |
| `apps/cards/view.ts:165` | Explicit `noBorder()` preserves embedded layout |
| `apps/wrench/view.ts:4484` | Explicit `noBorder()` preserves embedded layout |
| `apps/wrench/bindings-view.ts:53` | Explicit `noBorder()` preserves embedded layout |
| `apps/wrench/debug-view.ts:128` | Explicit `noBorder()` preserves embedded layout |
| `apps/calendar/calendar-editor-window.ts:203` | Keep existing explicit border |
| `apps/calendar/calendar-actions.ts:81` | Explicit `noBorder()` preserves embedded layout |
| `apps/settings-screensaver/view.ts:140` | Explicit `noBorder()` preserves embedded layout |
| `sdk/gui/internal/widgets/column-browser.ts:424` | Explicit `noBorder()` preserves embedded layout |
| `sdk/gui/internal/widgets/quick-open.ts:290` | Explicit `noBorder()` preserves embedded layout |
| `sdk/gui/internal/widgets/history-panel.ts:170` | Explicit `noBorder()` preserves embedded layout |
| `sdk/gui/internal/widgets/history-panel.ts:239` | Explicit `noBorder()` preserves embedded layout |
| `sdk/gui/internal/widgets/property-grid.ts:809` | Explicit `noBorder()` preserves embedded layout |
| `sdk/gui/internal/widgets/folder-list.ts:31` | Keep existing explicit border |
| `sdk/gui/internal/widgets/file-list.ts:29` | Keep existing explicit border |
| `sdk/gui/internal/widgets/editor-chrome-widgets.ts:322` | Explicit `noBorder()` preserves embedded layout |
| `sdk/gui/internal/widgets/console.ts:494` | Explicit `noBorder()` preserves embedded layout |
| `sdk/gui/internal/widgets/sidebar.ts:140` | Explicit `noBorder()` preserves embedded layout |
| `sdk/system/documents/internal/document-dialog.ts:246` | Explicit `noBorder()` preserves embedded layout |

## Buttons

The TypeScript AST inventory found 316 direct `Button` constructions, plus one aliased `CellButton` construction in `apps/internals/view-processes.ts`. The direct sites use 48 ghost, 47 tool, and 9 icon looks; the remaining 212 include 13 tint recipes, one segmented recipe, one dynamic command-button look, and 197 standard buttons. Both subclasses (`StatusToggle`, `ColorPicker`) select ghost looks. The alias supplies its own font, padding, colors and states. Authored layout and paint still override the recipe; standard hover/pressed colors do not restore borders on `noBorder()` controls or replace custom foreground colors.

The first change added vertical centering. The follow-up moves the ordinary `.dialog()` face into the standard recipe: 15px text, 16px horizontal padding, foreground border at 55% opacity, and accent hover/pressed fill (12%), border (70%), and ink. The 18px line height, 3px vertical padding, 72px minimum width, square corners, and keyboard focus ring remain. Ordinary intrinsic-height buttons still measure 26px. Primary tint and mobile sizing remained explicit options in the styling PR; the Enter-key follow-up below adds the default-action behavior. No-argument `.dialog()` calls were removed from Run, login, and Chirp.

Every construction site was checked for fixed or constrained dimensions, custom padding/typography, child layouts, look transitions, and authored interaction states. Ghost, tool, icon, tint and segmented recipes keep their existing appearance. Content-sized standard actions adopt the new default width. Explicit fonts and padding continue to win.

| Constrained use | Audit result |
| --- | --- |
| Date-picker previous/next (30px) | Explicit horizontal padding 0 |
| Page floating-object controls (26px) | Explicit horizontal padding 0; glyphs centered |
| Clock previous/next (28px) | Explicit horizontal padding 0 |
| Solitaire's compact action strip | Explicit horizontal padding 8 |
| Hearts New Match and Reversi New Game | Explicit horizontal padding 8 |
| Calculator's 19 keys | Existing font 18px and horizontal padding 0 retained |
| Other fixed TS controls (Buzz, Internals, Speech, Terminal, taskbar, Calendar, Display) | Existing explicit padding/typography retained |
| Remaining saved buttons | Captions fit their declared widths without overrides |

Wrench's Font property now reads the button look's size. Like padding, it is derived when omitted, so switching to a tool look retains that look's font. Explicitly saved fonts (including 14px) still apply and round-trip. `StatusToggle` inherits the derived property while retaining its 14px ghost face; `ColorPicker` omits Font from its designer.

All 69 saved buttons across 19 shipped projects retain their declared geometry: 49 Fixed and 19 Fill heights are preserved; Telnet explicitly opts its Connect button into Hug. There are no programmatic `Button.new` uses in shipped Wren code. The generator carries the new Toolbox default from the TypeScript class annotation. File parsing keeps the historical meaning of omitted sizing (Fixed), while serialization always writes Hug/Fill explicitly. Click-to-place uses the new default; draw-to-size and resize remain Fixed.

## Verification

- `apps/wrench/control-defaults.test.ts` loads and round-trips all 19 affected shipped projects, checking each button/list size and sizing mode (432 assertions).
- Layout tests check fixed-height and intrinsic-height button captions, mnemonic text, and explicit Top/Bottom overrides.
- Wrench tests cover new-control defaults, old file round trips, collaboration, draw-to-size, resize, and designer selection.
- The final `bun run test` run passes all four shards: 14,536 passed, 135 skipped, zero failures. Earlier failures exposed fontless Skia fixtures and unscripted Hug measurements in the recording designer fixture; those fixtures now supply the required data. Lint and formatting also pass.
- Follow-up checks render all 69 saved buttons at their declared dimensions in DOM and Skia. A browser measurement using computed fonts and padding reports zero clipped captions. Clock and the date picker were also checked in their running UI. Telnet Connect and Run actions both measure 26px high, with 15px text and 3px/16px padding.
- Visual checks: Telnet before/after in DOM and Skia, Wrench designer, list mouse/keyboard selection, and reference comparisons for Calculator, Tasks, and Porthole. Calculator retains its key grid; Tasks and Porthole retain their open-edge lists.

The initial typecheck failures in `sdk/lib/linux/internal/pcm-worklet.ts` and `sdk/wren/main.ts` reproduced at the reference revision. Integrating current `main` supplied their upstream fixes; typecheck now passes, including the public toolkit API gate. The final full suite ran with local socket access so the relay lifecycle test could bind its listening socket.

## Enter-key follow-up

After PR #2326 merged, a real `Button.dialog({ primary: true })` in a window with a text field reported `isDefaultButton() === false`; pressing Enter activated nothing in both DOM and Skia. The helper now declares the existing toolkit default action. Explicit `primary: false` clears it, and mobile-only calls leave an independently declared default unchanged. Callers may chain `defaultButton(false)` to keep only the accent appearance.

All 12 production `.dialog()` calls were audited (nine primary-role calls and three mobile-only calls):

| Caller | Result |
| --- | --- |
| Run | Primary registers the default action; Browse, Cancel, and Run use semantic `onClick` callbacks so focused Enter/Space work. `focusOnPress(false)` preserves the input focus on pointer interaction. |
| Login, logoff, and mobile warning | Primary buttons register the default; existing dialog key handlers still own their special handling. |
| System modal/sheet dialogs | Primary registers the default; existing modified-Enter and dismissal handling remains. |
| System floating dialogs | Explicitly clear the default action so an unsolicited question does not gain an Enter action. |
| Chirp Edit Profile, Follow, direct-message Send, composer Send | Explicitly clear the default action. Profile accents remain local actions; recipient-field Enter does not send a message; composer sending retains Mod+Enter. |
| Three mobile-only calls | No default action is changed. |

Regression tests exercise primary Enter from a field and without focus, focused buttons keeping their own Enter, multiline input, disabled actions, modifier chords, repeats, IME composition, clearing/overriding primary, mobile sizing, and modal/floating declarations. Real keyboard checks in DOM and Skia verify exactly one primary activation, Run launching Calculator, Browse opening the picker, and Cancel closing Run. Telnet’s existing default Connect action also reaches hostname validation with an empty host, without opening a connection. The follow-up full suite passes all four shards: 14,538 passed, 135 skipped, zero failures.
