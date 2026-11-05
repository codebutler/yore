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

The TypeScript AST inventory found 316 `Button` constructions: 212 with the standard/default look, 48 ghost, 47 tool, and 9 icon. Look changes, custom recipes, child layouts, sizing overrides, and explicit vertical alignment were checked. The alignment fix only adds `verticalAlignment: middle` to the standard recipe. Authored alignment still overrides it; row/column layouts continue using their own alignment. Ghost, tool, icon, tint, tab, and segmented recipes are unchanged. It does not change TypeScript button dimensions.

All 69 saved buttons across 19 shipped projects retain their declared geometry: 49 Fixed and 19 Fill heights are preserved; Telnet explicitly opts its Connect button into Hug. There are no programmatic `Button.new` uses in shipped Wren code. The generator carries the new Toolbox default from the TypeScript class annotation. File parsing keeps the historical meaning of omitted sizing (Fixed), while serialization always writes Hug/Fill explicitly. Click-to-place uses the new default; draw-to-size and resize remain Fixed.

## Verification

- `apps/wrench/control-defaults.test.ts` loads and round-trips all 19 affected shipped projects, checking each button/list size and sizing mode (432 assertions).
- Layout tests check fixed-height and intrinsic-height button captions, mnemonic text, and explicit Top/Bottom overrides.
- Wrench tests cover new-control defaults, old file round trips, collaboration, draw-to-size, resize, and designer selection.
- All tests in the repository were attempted across four shards. Failures introduced by the new defaults were traced to fontless Skia fixtures and unscripted Hug measurements in the recording designer fixture; those fixtures now supply the required data.
- Visual checks: Telnet before/after in DOM and Skia, Wrench designer, list mouse/keyboard selection, and reference comparisons for Calculator, Tasks, and Porthole. Calculator retains its key grid; Tasks and Porthole retain their open-edge lists.

Repository-wide typecheck failures in `sdk/lib/linux/internal/pcm-worklet.ts` and `sdk/wren/main.ts` reproduce unchanged at the reference revision. The rich-text worker failures also reproduce at the reference. A relay test that requires a local listening socket passes outside the filesystem/network sandbox.
