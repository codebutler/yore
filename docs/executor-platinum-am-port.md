# Executor Platinum Appearance Manager — full port plan

**Issue:** #2707
**Status:** M0–M4 shipped in `codebutler/executor` ([#14](https://github.com/codebutler/executor/pull/14), [#15](https://github.com/codebutler/executor/pull/15), pinned at `f48f516b`) and re-vendored into `pc`; `DEFAULT_PREFS.appearance` flipped from `"mac"` to `"platinum"`.
- M0/M1: Gestalt `'appr'`/`'apvr'`, `0xAA74` dispatch, WDEF 64, CDEF 23/24/25, menu bar hook, Settings `platinum` option (pc#791).
- M2: Full WDEF 65 (modal/plain/shadow/modeless), full SDK 1.0.4 `DrawTheme*`/`SetTheme*`/`GetTheme*`/registration APIs, beveled menu bar & dividers.
- M3: Full CDEF 2..31 control zoo + 68k proc handle synthesis.
- M4: 21 color schemes & 18 highlight colors (`--platinum-scheme`/`--platinum-highlight`), WDEF 63/66/67, 1-bit monochrome degradation, `tests/platinum.cpp` + `scripts/platinum_visual_diff.py` visual diff harness, and `"platinum"` flipped to the default appearance.

## Goal

Classic Mac apps under Executor in pc look like **Mac OS 8/9 Platinum** (Silver):
striped document titlebars, Platinum menu bar, stock Platinum controls — and
guests see a real Appearance Manager via Gestalt `'appr'` / `'apvr'` and trap
`0xAA74` (`_AppearanceDispatch`).

## Decision (locked)

| Choice | Locked answer |
|---|---|
| Architecture | **Option 2 — native ROMlib** Appearance Manager + Platinum chrome in C++ |
| Chrome path | **Native defprocs only** (`C_wdef64`, `C_cdef23`, `C_cdef24`, `C_mbdf63`, `C_mdef63`) |
| Apple binaries | **Allowed as data** — glyphs, CLUTs, metrics extracted from `appearence/original/*.bin` into checked-in C arrays. Do **not** run Apple WDEF/CDEF/AppearanceLib as the chrome path |
| Theme for v1 | **Silver only** |
| Settings | Extend `--appearance` with `platinum`; hub option after M1 paints correctly |
| Default for new installs | Stay `mac` until M1 ships and looks right; flip later as a separate change |

**Not in this project:** running AppearanceLib / CFM AM as primary; clean-room
asset restrictions; resource-pack-only Platinum (that is pc#787’s mac/windows
path, which stays as-is).

Upstream pin: `vendor/executor/SOURCE.md` → `codebutler/executor` (Platinum PR).
Upstream `--appearance` is **not** AM (`rsys/appearance.h`).

RE source of truth: [`codebutler/appearence`](https://github.com/codebutler/appearence)
(Python/Pillow painters + 68k/PPC disasm). Port draw sequences and tables from
there into Executor QD calls — do not port `quickdraw.py`.

---

## 1. What exists today

### Executor

| Piece | Location | Reality |
|---|---|---|
| `--appearance mac\|windows` | `src/appearance.cpp` | Resource overlay into System map |
| Packs | `vendor/executor/appearance/` | Seeded by `executor-worker.ts` |
| Window chrome | `wind/windDocdef.cpp` `C_wdef0` | Sys7 document/dialog |
| Controls | `ctl/ctlStddef.cpp` `C_cdef0`, `ctlArrows.cpp` `C_cdef16` | Sys7 buttons + scrollbar |
| Menus | `menu/stdmbdf.cpp`, `stdmdef.cpp` | Sys7 bar/items |
| Gestalt | `gestalt.cpp` | No `'appr'` / `'apvr'` |
| AM traps | — | Absent |
| Rootless | `pcbridge`, `--bpp 32` | Direct XRGB PixMaps |
| Settings | `apps/executor/settings.ts` | `"mac" \| "windows"` |

### `appearence` RE (transfer inventory)

| Layer | Status | Port as |
|---|---|---|
| WDEF 64–67 | Done; WDEF 64 ~99.9% | Native `C_wdef64` (+65 in M2) |
| CDEF 23/24 | Done | Native `C_cdef23` / `C_cdef24` |
| MDEF/MBDF 63 | Done | Native `C_mdef63` / `C_mbdf63` |
| DrawTheme\* (SDK 1.0.4) | 16/17 Pillow | Native `0xAA74` handlers |
| `platinum.py` / `colors.py` / metrics | Pure data | `theme_data.*` |
| Glyphs in `original/*.bin` | Extractable | `theme_glyphs.*` byte arrays |
| Gestalt / trap dispatch | **Absent** | New in Executor |
| AppearanceLib as runnable AM | Research only | Not used as runtime |

Full SDK 1.0.4 API list (all `THREEWORDINLINE(0x303C, sel, 0xAA74)`):

| Selector | API |
|---|---|
| `0x0001` | `SetThemePen` |
| `0x0002` | `SetThemeBackground` |
| `0x0003` | `SetThemeTextColor` |
| `0x0004` | `SetThemeWindowBackground` |
| `0x0005` | `DrawThemeWindowHeader` |
| `0x0006` | `DrawThemeWindowListViewHeader` |
| `0x0007` | `DrawThemePlacard` |
| `0x0008` | `DrawThemeModelessDialogFrame` |
| `0x0009` | `DrawThemeEditTextFrame` |
| `0x000A` | `DrawThemeListBoxFrame` |
| `0x000B` | `DrawThemeFocusRect` |
| `0x000C` | `DrawThemePrimaryGroup` |
| `0x000D` | `DrawThemeSecondaryGroup` |
| `0x000E` | `DrawThemeSeparator` |
| `0x0015` | `RegisterAppearanceClient` |
| `0x0016` | `UnregisterAppearanceClient` |
| `0x0018` | `DrawThemeMenuBarBackground` |
| `0x0019` | `DrawThemeMenuTitle` |
| `0x001A` | `GetThemeMenuBarHeight` |
| `0x001B` | `DrawThemeMenuBackground` |
| `0x001C` | `GetThemeMenuBackgroundRegion` |
| `0x001D` | `DrawThemeMenuItem` |
| `0x001E` | `DrawThemeMenuSeparator` |
| `0x001F` | `GetThemeMenuSeparatorHeight` |
| `0x0020` | `GetThemeMenuItemExtra` |
| `0x0021` | `GetThemeMenuTitleExtra` |
| `0x0022` | `DrawThemeGenericWell` |
| `0x0023` | `DrawThemeFocusRegion` |
| `0x0024` | `IsThemeInColor` |
| `0x0025` | `GetThemeAccentColors` |

Gestalt: `'appr'` bit 0 = exists, bit 1 = compat mode; `'apvr'` version
(`0x0101` = Appearance 1.0.1, covers the menu DrawTheme\* set).

---

## 2. Target architecture

```
Guest app
   │
   ├─ Window/Control/Menu Managers ──► ROMlib_defs / GetResource
   │                                      │
   │                                      ▼
   │                               Native Platinum defprocs
   │                               (wdef/cdef/menu_platinum.cpp)
   │                                      │
   ├─ Gestalt('appr'|'apvr') ─────────► pc_platinum_init registration
   │
   └─ Trap 0xAA74 ────────────────────► appearance_mgr.cpp
                                           DrawTheme* / SetTheme* / …
                                              │
                                              ▼
                                    theme_data + theme_glyphs
                                    theme_qd (RGB / 32bpp glyph blit)
                                              │
                                              ▼
                                    QuickDraw → pcbridge 32bpp → canvas
```

### Classic proc-ID remapping (required)

Stock apps use WDEF 0, CDEF 0 (push/check/radio), scrollbar CDEF 1 (Executor:
`C_cdef16`). When `--appearance platinum`:

| Classic ID | Platinum native |
|---|---|
| WDEF 0 (document variant) | `C_wdef64` draw/hit/rgn path for document chrome |
| CDEF 0 vars push/check/radio | `C_cdef23` vars 0–2 |
| Scrollbar CDEF (`C_cdef16` / proc 1) | `C_cdef24` |
| MBDF 0 / MDEF 0 | `C_mbdf63` / `C_mdef63` |

Implementation: when Platinum mode is on, `ROMlib_defs` entries for those classic
slots point at the Platinum natives (same pattern as today’s Sys7 natives). Do
not depend on apps requesting WDEF 64 / CDEF 23 by number.

Dialog windows that already use dialog proc IDs: M1 may still draw document-style
Platinum chrome for the common Browser/TeachText paths; dedicated WDEF 65 lands
in M2.

---

## 3. Module layout

```
vendor/executor/
  platinum/
    README.md
    integrate.py                 # CMake sources + main.cpp → pc_platinum_init()
    include/rsys/appearance_mgr.h
    appearance_mgr.cpp           # Gestalt helpers, 0xAA74 dispatch, Register*
    theme_data.cpp / .h          # Silver palette, metrics, brush→RGB, text colors
    theme_glyphs.cpp / .h        # Embedded 4bpp/1bpp glyphs + CLUTs from RE bins
    theme_qd.cpp / .h            # RGBForeColor helpers, glyph expand→32bpp CopyBits
    wdef_platinum.cpp            # C_wdef64 (+ C_wdef65 in M2)
    cdef_platinum.cpp            # C_cdef23, C_cdef24 (+ more in M3)
    menu_platinum.cpp            # C_mbdf63, C_mdef63
  patches/
    executor-platinum-hooks.patch
      # - appearance enum: appearance_platinum
      # - CLI --appearance platinum
      # - ROMlib_defs: classic IDs → Platinum natives when mode on
      # - tooltrap 0xAA74 → C_AppearanceDispatch
  appearance/                    # mac/windows packs unchanged
  build.sh                       # apply hooks patch; run platinum/integrate.py
  SOURCE.md                      # document platinum/ row
```

**JS (M1 end):**

- `settings.ts` — `ExecutorAppearance = "mac" | "windows" | "platinum"`
- `hub-view.ts` — Settings label e.g. “Mac OS 8 Platinum”
- `settings.test.ts` — boot args
- `executor-worker.ts` — no new pack seed required (native path; no `platinum.rsrc`)

**Local AM header:** until Multiversal grows `Appearance.h`, keep SDK 1.0.4
enums/selectors under `platinum/include/`.

---

## 4. Drawing rules (32bpp rootless)

pc rootless uses private **32bpp XRGB** window buffers (`pcbridge`). All Platinum
paint must:

1. Use `RGBForeColor` / `RGBBackColor` + `PaintRect` / `FrameRect` / `Line` for
   procedural chrome (never assume 1-bit or indexed ports).
2. Expand 4bpp glyphs through an explicit CLUT into a temporary 32bpp PixMap (or
   per-pixel RGB), then `CopyBits` / `CopyMask`.
3. Set colors explicitly every draw — same class of bug as
   `executor-color-dialogs.patch` (B&W GrafPort chrome invisible at 32bpp).
4. Match WDEF 64 / CDEF 23 draw **order** from `appearence` docs (cited offsets
   in Python comments → keep those citations in C++).

Reference specs while porting:

- `appearence/docs/PLATINUM_TITLEBAR_SPEC.md`
- `appearence/docs/WDEF64_FINDINGS.md`, `wdef64_draw_trace.md`
- `appearence/docs/CDEF23_PUSHBUTTON_TRACE.md`, `CDEF_FINDINGS.md`
- `appearence/appearance/wdefs/wdef64_document.py`
- `appearence/appearance/cdefs/cdef23_buttons.py`, `cdef24_scrollbar.py`
- `appearence/appearance/mdefs/mbdf_standard.py`, `mdef_standard.py`

---

## 5. Milestones

### M0 — Scaffold

**Deliver**

1. Create the codebutler/executor fork (`src/platinum/`) with empty/stub sources + `integrate.py`.
2. `executor-platinum-hooks.patch`:
   - `appearance_platinum` in `rsys/appearance.h` + parse in `appearance.cpp` / CLI
   - Register tooltrap `0xAA74` → `C_AppearanceDispatch`
3. `pc_platinum_init()` after `InitResources()`:
   - `ROMlib_add_to_gestalt_list('appr', noErr, 1 << gestaltAppearanceExists)`
   - `ROMlib_add_to_gestalt_list('apvr', noErr, 0x0101)`
4. Dispatcher switch: `RegisterAppearanceClient` / `UnregisterAppearanceClient`
   return `noErr`; every other selector returns a stable “unimplemented” /
   no-op that does not crash (prefer `noErr` + no draw for Draw\* until M1 fills
   them, or `unimpErr` — pick **`noErr` + no-op** so Appearance-savvy apps keep
   running).
5. Document in `SOURCE.md` + `platinum/README.md` (provenance: appearence RE).

**Done when**

- Wasm rebuild succeeds.
- Guest `Gestalt('appr')` / `'apvr'` succeed under `--appearance platinum`.
- `--appearance mac|windows` unchanged.

---

### M1 — TeachText + Browser Platinum

**Deliver (in this order)**

#### M1.1 — Theme data + QD helpers

- Port Silver palette, `BASE_PALETTE`, titlebar metrics (19px), widget sizes,
  menu metrics (bar height 20, separator 12, item extras) from
  `appearence/appearance/{platinum,colors,constants}.py`.
- `theme_qd`: `Platinum_RGBFore/Back`, `Platinum_PaintRect`,
  `Platinum_BlitGlyph4` (nibble + CLUT → 32bpp).
- Embed WDEF 64 widget glyphs + CDEF 23 check/radio glyphs + CDEF 24
  arrow/grip glyphs from `original/*.bin` into `theme_glyphs.cpp` (generation
  script may live in-repo under `platinum/tools/` or one-shot from appearence;
  **committed output** is the C arrays).

#### M1.2 — Document window (`C_wdef64`)

Implement WDEF messages:

| Message | Behavior |
|---|---|
| `wCalcRgns` | Struct/cont regions for 19px titlebar, 1px frame, grow box; match Platinum content inset |
| `wDraw` | Frame → titlebar fill → stripes → embossed title → widgets → final black FrameRect (`PLATINUM_TITLEBAR_SPEC` / wdef64 draw trace) |
| `wHit` | Close, zoom, collapse (hit only), drag, grow |
| `wDrawGIcon` | Grow box |
| `wGrow` | Grow feedback |
| `wNew` / `wDispose` | Minimal |

Active vs inactive titlebar colors from Silver tables. Collapse click may no-op
if Executor lacks collapse support; **still draw and hit-test** the widget.

Wire: when Platinum mode, classic document WDEF 0 → this native.

#### M1.3 — Menu bar + menus (`C_mbdf63`, `C_mdef63`)

- Menu bar: `#CCCCCC` fill, bevel, bottom black line; selected title inverted.
- Pulldown: white background, gray drop shadow, item hilite `#3366CC`,
  separators as dark+light pair, hierarchical arrows.
- Prefer implementing paint by calling the same primitives as DrawThemeMenu\*
  (so M1.5 is shared code, not a second paint path).
- Respect `MBarHeight` / menubar strip clipping (`executor-menubar-gap.patch`).

Wire: Platinum mode → MBDF 0 / MDEF 0 slots use these natives.

#### M1.4 — Stock controls (`C_cdef23`, `C_cdef24`)

**CDEF 23** variants 0–2 only:

- Push button: face fill, 4-layer bevel, pressed, default ring, disabled.
- Checkbox / radio: 4bpp glyphs + label; on/off/mixed/disabled as RE’d.

**CDEF 24** scrollbar:

- Track, arrows (glyphs), thumb + grip, pressed/inactive, horizontal + vertical.
- Tracking/thumb math can follow Executor’s existing `C_cdef16` behavior with
  Platinum hit geometry.

Wire: Platinum mode → CDEF 0 button family + scrollbar slot.

#### M1.5 — DrawTheme\* used by M1 chrome

Implement for real (shared with menu natives):

- `DrawThemeMenuBarBackground`, `DrawThemeMenuTitle`, `DrawThemeMenuBackground`,
  `DrawThemeMenuItem`, `DrawThemeMenuSeparator`
- `GetThemeMenuBarHeight`, `GetThemeMenuSeparatorHeight`,
  `GetThemeMenuItemExtra`, `GetThemeMenuTitleExtra`
- `DrawThemeEditTextFrame` / `DrawThemeListBoxFrame` (TeachText / dialogs)
- `DrawThemeFocusRect` (if default buttons / focus show up)

Leave other selectors as no-op `noErr` until M2.

#### M1.6 — Hub Settings + verification

- Add `"platinum"` to Settings; label clearly experimental until M1 accepted.
- Playwright: Browser + TeachText under Platinum; sample titlebar stripe color,
  menu bar fill, a push-button face (same spirit as pc#787 caption sampling).
- Manual eyeball against `appearence` demo renders (soft reference).

**M1 done when (rootless 32bpp)**

1. Browser: Platinum document windows + Platinum menu bar.
2. TeachText: Platinum frame; push buttons + scrollbars read as Platinum.
3. `Gestalt('appr')` / `'apvr'` OK.
4. mac/windows packs still correct.
5. No Sys7 racing stripes / Win blue captions in Platinum mode.

**M1 non-goals**

- Color schemes beyond Silver; live theme switch
- WDEF 65/66/67; full CDEF zoo
- Carbon APIs; AppearanceLib execution
- Finder parity; perfect title font; framed 1-bit polish
- Making Platinum the default appearance

---

### M2 — Dialogs + full SDK 1.0.4 AM surface

1. `C_wdef65` modal/modeless dialog frames (and movable modal 66 if needed for
   apps we run).
2. Remaining DrawTheme\*: WindowHeader, ListViewHeader, Placard,
   ModelessDialogFrame, Primary/SecondaryGroup, Separator, GenericWell,
   FocusRegion.
3. `SetThemePen` / `SetThemeBackground` / `SetThemeTextColor` /
   `SetThemeWindowBackground` apply solid RGB to the current port (Platinum
   brushes are colors; save/restore pen state as SDK notes require).
4. `IsThemeInColor`, `GetThemeAccentColors` (Silver accents).
5. `GetThemeMenuBackgroundRegion`.
6. `RegisterAppearanceClient` / Unregister: track process registration;
   return the SDK error codes on double-register / missing unregister.

**Done when:** standard alerts/dialogs and Appearance-savvy draw calls look
Platinum; SDK 1.0.4 selector table has no crashy stubs.

---

### M3 — Control zoo (by traffic)

Port remaining CDEFs from `appearence/appearance/cdefs/`, glyphs from
`original/cdef_*.bin`, in this order:

1. Popup button (25), popup arrow (12)
2. Edit/static text (17/18) if still needed beyond DrawTheme frames
3. Progress (5), slider (3)
4. Tabs (8), group box (10), separator (9)
5. Bevel (2), disclosure (4), list box (22), window header (21)
6. Little/chasing arrows, image well, placard, user pane / radio group

Wire each into Control Manager when Platinum mode is on for the corresponding
proc IDs / variants.

---

### M4 — Polish

1. Color schemes from `COLOR_SCHEMES` (optional Settings or Gestalt later).
2. Independent highlight colors (`HIGHLIGHT_COLORS`) for menu/focus/selection.
3. Utility/floating windows (WDEF 63/67).
4. Framed / `--bpp 1` degradation path.
5. Fidelity pass vs `appearence` reference PNGs for WDEF 64 / CDEF 23.
6. Consider defaulting new rootless instances to Platinum (separate prefs change).

---

## 6. Patch / build / verify workflow (every engine milestone)

1. Edit `codebutler/executor src/platinum/*` + `patches/executor-platinum-hooks.patch`.
2. `bash vendor/executor/build.sh` → refresh `executor.wasm` / `executor.mjs`.
3. Update `SOURCE.md` if layout/flags change.
4. JS Settings + tests when exposing the mode in the hub.
5. Playwright visual checks for M1+.
6. `bun run lint && bun run format:check && bun run typecheck && bun test` for
   any JS touches.

Debug: `localStorage['cb.executor.platinumDebug']='1'` → log appearance mode,
WDEF/CDEF/MBDF proc routing, and `0xAA74` selectors. Leave gated logging in-tree.

---

## 7. Risks and mitigations

| Risk | Mitigation |
|---|---|
| `wCalcRgns` inset wrong → content/chrome clash | Port region math from WDEF 64 RE before trusting paint; compare content rect to Sys7 for same window size |
| Glyph blit wrong on 32bpp | Centralize in `theme_qd`; unit-test nibble→RGB expand |
| Menu bar clip / strip bugs | Reuse menubar-gap fix; paint only within `MBarHeight` |
| Appearance-savvy app calls unimplemented DrawTheme\* | M0/M1 no-op `noErr`; fill in M2 before promoting Settings copy from “experimental” |
| Title font looks off | Accept Charcoal/Chicago from Executor fonts for M1 |
| Wasm size | M1 embeds only glyphs needed for WDEF64 widgets + CDEF23/24 |

---

## 8. Resolved product choices

| Question | Answer |
|---|---|
| A (native) vs B (68k overlay)? | **A only.** Apple bins → data, not runnable chrome |
| Collapse box? | Draw + hit; action may no-op until Window Manager supports collapse |
| Default appearance? | Remain `mac` until after M1 acceptance |
| AppearanceLib later? | Out of scope; revisit only if native path fails a concrete app |

---

## 9. File → ownership map

| Concern | Owner files |
|---|---|
| Mode flag / CLI | `patches/…` → `appearance.h`, `appearance.cpp`, `main.cpp` |
| Boot init | `platinum/integrate.py` → `pc_platinum_init` in `appearance_mgr.cpp` |
| Gestalt | `appearance_mgr.cpp` |
| Trap `0xAA74` | hooks patch + `appearance_mgr.cpp` |
| Tables / glyphs | `theme_data.*`, `theme_glyphs.*` |
| 32bpp paint helpers | `theme_qd.*` |
| Windows | `wdef_platinum.cpp` |
| Controls | `cdef_platinum.cpp` |
| Menus | `menu_platinum.cpp` |
| Hub | `settings.ts`, `hub-view.ts`, `settings.test.ts` |

---

## 10. References

- RE: https://github.com/codebutler/appearence — `CLAUDE.md`, `docs/PLATINUM_TITLEBAR_SPEC.md`
- SDK: `appearence/original/Appearance SDK 1.0.4/.../Appearance.h`
- Executor vendor: `vendor/executor/SOURCE.md`, `appearance/README.md`
- Integrate pattern: `vendor/executor/pc_vfs/integrate.py`
- 32bpp dialog footgun: `patches/executor-color-dialogs.patch`
- Pack Settings (not AM): pc#787
