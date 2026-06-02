# pc-ui v2 — Code-Quality Damage Map

**The v2 architecture (SES compartments / inert ElementSpec / custom renderer) is SOUND and STAYS.** This audit is about implementation slop, not the foundation. The renderer, the membrane, the inert-spec model, and the SES confinement all work. What is wrong is the *code on top of them*: bloated, copy-pasted, call-form-authored, comment-narrated, and parity-incomplete. The correct versions are uniformly much smaller. Every recommendation below is **rework-in-place**, never restart.

---

## 1. Executive summary

| Metric | Count |
|---|---|
| Files reviewed | 108 |
| Verdict: `clean` | 19 |
| Verdict: `needs-rework` | 62 |
| Verdict: `rewrite` | 27 |
| **Findings: blocker** | 38 |
| **Findings: should-fix** | 168 |
| **Findings: nit** | 110 |
| **Total findings** | 316 |

**Headline: the slop is pervasive and systemic, not localized.** Only ~18% of files are clean, and almost all of those are pure data files (manifests, type barrels) or tiny leaf probes. Every layer with real UI code — apps, widgets, recipes, pc-ui-dom widgets, system chrome — is dominated by `needs-rework`/`rewrite`. The same dozen mistakes recur in nearly every file, which is the good news: a small set of **systemic root-fixes** (Section 5) collapses the bulk of the 316 findings. The single calibration case (clock) really did exhibit the whole catalog, and the rest of the tree confirmed the assumption — the patterns are copy-pasted, so they die in batches.

The dominant failure modes, in order:
1. **Call-form UI and helper-functions-that-return-spec** instead of JSX (P6) — the most flagrant and most-cited violation; whole `.tsx` files contain zero JSX.
2. **History/phase narration comments** (P10) — comment-to-code ratios routinely 40–55%; many files are half essay.
3. **Post-hoc `spec.attrs` mutation** (P7) — 20 files reach around the JSX `data-*` channel, almost always justified by a *factually false* "Box only carries the BOX_ATTRS allowlist" comment.
4. **Loose style consts instead of recipes** (P5) and **dead/missing v1 parity** (P11) tied for fourth.

---

## 2. Per-pattern tally (ranked by prevalence)

| Rank | Pattern | Files hit | Worst offenders |
|---|---|---|---|
| 1 | **P10** history/phase narration | ~55 | `entries.ts` (37% comments), `tooltip.tsx` (50%), `window.tsx`, `primitives-impl.ts`, `renderer.ts`, every taskbar unit |
| 2 | **P6** call-form / helper-returns-WidgetTree | ~30 | `widget-spec/index.tsx` (0 JSX), `specpage/index.tsx` (0 JSX), `desktop-shell.ts`, `desktop.ts`, `dialog.ts`, `dialog-host.ts`, `menu-host.ts`, `files.ts`, `widget-gallery/*` |
| 3 | **P7** post-hoc `spec.attrs` mutation | 20 | `tree.tsx`, `sidebar.tsx` (3×), `folder-view.tsx`, `document-window.tsx`, `form-field.tsx` (mutates a *sub-widget's* spec), `tool-button.tsx`, `cell.ts` |
| 4 | **P5** loose style consts vs recipe | ~24 | `list-tile.tsx`, `desktop-shell.ts` (13 consts), `button.tsx`, `menu.tsx`/`menu-host.ts`, `token-field.ts` (5 no-variant recipes), `sidebar.tsx`, `tree.tsx` |
| 4 | **P11** v1 parity regressions | ~40 | `desktop.ts` (7 missing systems), `desktop-shell.ts` (gutted Start menu), `window-manager/index.ts` (maximize/clamp), `text/index.tsx` (no editor/collab/multi-window), `tray.tsx` (dead EQ bars), `calc` (no keyboard) |
| 6 | **P12** bloat (excess complexity) | ~22 | `list-view.tsx` (dead grid mode), `webview.tsx`/`rich-text-editor.tsx` (60-line files for one box), `recipe.ts` (dead compoundVariants), `desktop-shell.ts` |
| 7 | **P1** untyped-vendor wrapper / cast | ~12 | `filer/index.tsx`, `find.ts`, `clock.tsx`, `mines/index.tsx`, `folder-view.tsx`, `path-bar.tsx`, `table.tsx` (all the `signal<T>`/`createSignal<T>` wrappers), `global-emotion.ts`, `visual-escape-probe`, `starfield` |
| 8 | **P4** duplicated utility / copy-paste | ~14 | `sandbox-host.ts`/`load-chrome.ts`/`launch-visual.ts` (3× loader), `desktop.ts` (copies `section-layout.js`+`canvas-grid.js`), `identicon.tsx` (inlined SHA-256), `formatBytes`×3, `isCtx2D`×3 |
| 9 | **P2** reactivity laundered through barrel | ~14 | Every app importing `createSignal` from `"pc-ui"` (calc, clock, filer, text, mines, all probes) — root cause is `index.ts:16` |
| 10 | **P8** untyped boundary (`unknown` re-narrowed) | ~12 | Canvas `draw(ctx: unknown)` → `isCtx2D` in clock/mines/starfield/widget-spec; `vfsList`→`as FsEntry[]`; `EventHandler = (...args: unknown[])`; `App(): unknown` |
| 11 | **P9** reactivity correctness / leaks | ~9 | `clock.tsx` (dead effect, real leak — **blocker**), `escape-probe` (leaked keyboard handler — **blocker**), `list-view.tsx` (unremoved RO + scroll listener), `window.tsx` (path-dependent effect owner), `tree-sidebar.ts` (ver-counter) |
| 12 | **P3** hardcoded data a built-in provides | ~8 | `clock.tsx`/clock-app (MONTHS/DOW + manual 12h math), `entries.ts` (re-declares VT323), `time-picker.tsx` (naive `h:m` concat), `widget-spec` (re-lists variant enums) |
| 13 | **P13** imperative where reactive is simpler | ~7 | `task-strip.tsx` (hand-rolled keyed-list diff), `clock`/`mines` (CanvasController.redraw from tick), `tree-sidebar.ts` (ver-counter), `quick-launch.tsx` (manual enter/leave animation) |

---

## 3. Per-area breakdown (finding density + verdict mix)

| Area | Files | clean / rework / rewrite | Dominant patterns | Assessment |
|---|---|---|---|---|
| **apps** (`js/apps/**`) | ~40 | 8 / 24 / 8 | P6, P2, P1, P10, P11 | Worst-per-file for *parity*: Text/Filer/calc all under-implement v1. Probes mostly fine. `specpage`+`widget-spec` are 0-JSX rewrites. |
| **widgets** (`js/lib/pc-ui/widgets/**`) | ~32 | 7 / 18 / 7 | P7, P5, P10, P11 | The P7 epicenter (post-hoc attrs in ~15 widgets). Comment-to-code inverted everywhere. `list-tile`/`tabs`/`spreadsheet`/`time-picker` are rewrites. |
| **recipes** (`js/lib/pc-ui/recipes/**`) | ~30 | ~10 / ~20 / 0 | P10, P11, P12 | No rewrites — recipes are structurally right. But riddled with **missing `:focus`/`:active`/`:disabled` states** (P11) and **fabricated v1 provenance** (cited values that don't exist in v1). Several no-variant recipes that should be plain consts. |
| **pc-ui core** (`js/lib/pc-ui/*.ts`) | ~6 | 2 / 4 / 0 | P10, P1, P2 | `index.ts:16` is the P2 root. `recipe.ts` API name diverges from CLAUDE.md (`defineRecipe`/`baseStyle` vs documented `recipe`/`base`). `styled.ts` over-engineered for 1 use. |
| **pc-ui-dom** (`js/lib/pc-ui-dom/**`) | ~14 | 1 / 8 / 5 | P7, P8, P1, P12, P11 | Holds the **two biggest rewrites** (`folder-view.tsx`, `window.tsx`) and the **P8 source** (`makeDrawSurface` returns `object`). `list-view.tsx` has a dead grid mode + a real listener leak. |
| **pc-os** (`js/lib/pc-os/**`) | ~12 | 6 / 5 / 1 | P8, P6, P10, lint-laundering | `dialog.ts` is a rewrite (wrong artifact type: `.ts` building UI). `storage.ts`/`theme.ts` launder DOM access past a *misclassified* lint. `files.ts` is 60% under v1. `time.ts` diverges from spec. |
| **system** (`js/system/**`) | ~16 | 3 / 10 / 3 | P4, P6, P11, P10 | The **P4 epicenter** (triplicated SES loader). `desktop.ts` + `desktop-shell.ts` are 0-JSX rewrites with massive parity holes. `window-manager/index.ts` has the maximize-desync + off-screen-drag blockers. Taskbar units are imperative-DOM rewrites. |

**Worst layers:** `pc-ui-dom widgets` and `system chrome` (highest blocker density + the deepest parity holes). **Healthiest:** `recipes` (no rewrites, mostly missing-state fixes) and the `pc-os` facades that don't build UI.

---

## 4. The `rewrite` list (27 files) with blockers

### Apps
| File | Blockers |
|---|---|
| `js/system/taskbar/clock.tsx` | P9: dead `createEffect`/`onCleanup` (no Solid owner) → 1s interval + visibility listener leak forever. |
| `js/apps/clock/index.tsx` | P8 `draw(ctx: unknown)`+hand-rolled `isCtx2D`; P6 `calCells()`/`navBtn()` return WidgetTree + P7 attrs mutation. |
| `js/apps/text/index.tsx` | P6 call-form `TextArea({...})` + `editor()` returns spec; P11 ×4 — no CodeMirror editor, no collab/sharing, no multi-window (singleton), bare textarea. |
| `js/apps/specpage/index.tsx` | P6: entire file is call-form, **zero JSX** in a `.tsx`; `Section`/`P`/`Bullet` return spec. |
| `js/apps/specpage/index.test.ts` | P11: suite is **dead** (`window is not defined` at import); asserts obsolete `px-icon`/`cb-window` class contracts. |
| `js/apps/widget-spec/index.tsx` | P6: 332-line `.tsx` with **zero JSX intrinsics**; 7 spec-returning helpers; false "single-module/bun-test" rationale. |
| `js/apps/widget-gallery/entries.ts` | P8: canvas `instanceof CanvasRenderingContext2D` is **always false** → canvas renders nothing; P6 ~50 call-form builders; 37% comments. |

### Widgets
| File | Blockers |
|---|---|
| `js/lib/pc-ui/widgets/list-tile.tsx` | P10: multiple "Earlier this was wrong…" history walls (explicitly banned narration). |
| `js/lib/pc-ui/widgets/tabs.tsx` | P11: focusable tab has no Enter/Space activation; P7 attrs mutation; P9 `wire` mutates caller-owned specs. |
| `js/lib/pc-ui/widgets/spreadsheet.tsx` | P11: pixel-matched to the *wrong* v1 reference (gallery mock, not the Sheet app); P6 `headerCell`/`dataCell` return WidgetTree. |
| `js/lib/pc-ui/widgets/time-picker.tsx` | P6: whole body is call-form `Box({children:[Input,Text,Input]})`; P11 reinvents native `<input type=time>` with naive `h:m` concat (no padding/validation). |
| `js/lib/pc-ui-dom/widgets/folder-view.tsx` | P7 attrs mutation (×2); P8 ~40 lines of dead `ComposedGlyph` branches; P11 missing alias/shared badges + list-mode persist; P1 dead `createSignal` wrapper. |
| `js/lib/pc-ui-dom/widgets/list-view.tsx` | P12 dead grid mode (no consumer); P9 leaked scroll listener + ResizeObserver. |
| `js/lib/pc-ui-dom/widgets/video.tsx` | P11 non-functional chrome described as live; P11 missing hover/active states. |
| `js/lib/pc-ui-dom/widgets/webview.tsx` | "frames an iframe" comment is a **lie** — returns one empty `<Box>`; 60% comments. |
| `js/lib/pc-ui-dom/widgets/rich-text-editor.tsx` | 54/104 comment lines for one contenteditable div; chrome-only stand-in oversold. |

### pc-os / system
| File | Blockers |
|---|---|
| `js/lib/pc-os/dialog.ts` | P6: `.ts` file **building UI** via call-form (`Text({...})`, `Input({...})`) — must be `dialog.tsx` in JSX. |
| `js/system/load-chrome.ts` | P4: ~70% is a verbatim copy of the `sandbox-host.ts` SES loader (security-critical machinery copied 3 ways). |
| `js/system/desktop-shell.ts` | P6 0-JSX `.ts`; P5 13 style consts; P11 gutted Start menu (hardcoded categories, no VFS recursion, no pin/quick-launch/safe-zone); P11 hardcoded hostname; dead Run/Settings/Lock rows. |
| `js/system/desktop.ts` | P6 0-JSX `.ts`; P5 style-const cluster; P4 copies `section-layout.js`+`canvas-grid.js`; P11 7 missing systems (drag, marquee, keyboard nav, drop targets, alias badges, saved positions). |
| `js/system/taskbar/tray.tsx` | P11 dead EQ-bar visualizer (vars set, no rule reads them — a lie); P6 imperative `createElement` DOM builder. |
| `js/system/taskbar/quick-launch.tsx` | P6 imperative `buildIconEl` DOM builder; P13 hand-rolled enter/leave animation; P4 duplicated pin-resolution loops. |

(Note: `js/system/launch-visual.ts` carries a P4 *blocker* — the third loader copy — but its verdict is `needs-rework`, not `rewrite`, since its canvas live-binding is genuinely unique.)

---

## 5. Systemic root-fixes (each kills an entire class across many files)

These are the highest-leverage changes. Do them **first** — they delete findings in batches and unblock the per-file rework.

### RF-1 — Wire the Solid `.d.ts` + an explicit reactivity module-map entry
**Kills:** all of **P1** (~12 files) + all of **P2** (~14 files).
**What:** `js/types/solid.d.ts` already exists and types `createSignal<T>` correctly, but **there is no tsconfig `paths` entry mapping `/vendor/solid/solid.mjs` to it** (verified — `grep solid jsconfig.json` is empty), so bare `createSignal` resolves to `any` and every file hand-rolls a `signal<T>`/`createSignal<T>` wrapper (the .d.ts's own header says it "removes the need for the per-file `Signal<T>` re-typing wrappers"). Separately, apps can't import from `/vendor/solid/...` (the import-allowlist forbids it), so they're *forced* through the `"pc-ui"` barrel re-export (`index.ts:16`) — which the .d.ts header calls "bogus". **Fix:** (a) add the `paths` mapping so the .d.ts applies; (b) add an explicit `pc-os/reactive` (or `solid`) entry to `buildModuleMap` so apps import reactivity from a *named dependency*, not the widget barrel; (c) delete all 7 `signal<T>`/`createSignal<T>` wrappers and switch barrel imports to the new specifier. **Effort: ~1 hr.** Resolves the false "ships no .d.ts" premise repeated across folder-view/find/filer/path-bar/table/clock/mines.

### RF-2 — Typed `DrawSurface` + reactive Canvas (kill the `unknown` boundary and the controller)
**Kills:** **P8** for all canvas consumers (clock/mines/starfield/widget-spec/entries) + **P13** for the canvas-redraw apps.
**What:** `makeDrawSurface(ctx): object` and `applyCanvasDraw(draw: (ctx: unknown) => void)` (verified) erase the known shape, forcing the **identical `isCtx2D` guard copy-pasted into 3 apps** (verified) and a dead `instanceof CanvasRenderingContext2D` check in `entries.ts` that renders nothing. **Fix:** export a `DrawSurface` interface (the exact `CANVAS_METHODS`+`CANVAS_PROPS` surface) from `primitives-impl.ts`/`canvas.ts`; type `makeDrawSurface`'s return and `draw`/`redraw`'s callback as `DrawSurface`; delete every per-app guard. While there, expose a reactive draw seam so apps re-run `draw` on signal change instead of holding a `CanvasController.redraw()` and driving it from a tick loop. **Effort: ~2 hrs.** Also fixes the `entries.ts` canvas blocker outright.

### RF-3 — Make `data-*`/`aria-`/`role` first-class on every primitive; ban post-hoc mutation with a lint
**Kills:** **P7** entirely (20 files, verified count).
**What:** Box/Text already forward `data-*`/`aria-*` via `dataAriaAttrs`, yet ~15 widgets + 5 others still do `spec.attrs = {...spec.attrs, ...}`, each justified by a **false** "Box only carries the BOX_ATTRS allowlist" comment. One genuine gap: the **Label** widget doesn't forward `data-*`, which is why `form-field.tsx` mutates a *sub-widget's* spec. **Fix:** (a) widen Label (and any other primitive missing it) to forward `data-*`/`aria-*`; (b) sweep all 20 files to set attrs on JSX; (c) add a lint rule banning `.attrs =` assignment outside `spec.ts`. **Effort: ~2–3 hrs** (mechanical sweep).

### RF-4 — Hoist the SES compartment loader to ONE shared module
**Kills:** the **P4** blocker in `load-chrome.ts` (rewrite) + the P4 in `launch-visual.ts` + the P4 in `sandbox-host.ts`.
**What:** `loadSources`/`evalModule`/`makeRequire`/`toFetchUrl`/`resolveModulePath`/`RELATIVE_REQUIRE`/the console-harden facade + `new Compartment(...)` are **triplicated verbatim** across the three files (verified). This is the most security-sensitive code in the system, copied three ways — a confinement fix doesn't propagate. **Fix:** one `loadCompartmentModule({ entryPath, confineRoot, moduleMap, extras?, exportName, idLabel })` under `js/system/`; back all three call sites with it. `load-chrome.ts` collapses to ~20 lines; `launch-visual.ts` keeps only its unique canvas live-binding. **Effort: ~2 hrs.** Highest *risk-reduction* fix in the set.

### RF-5 — Exempt `js/lib/pc-os/` from the DOM-ban lint, then delete the laundering shims
**Kills:** the Reflect.get/`as ThemeHost`/`as Record<string,unknown>` laundering in `storage.ts`, `theme.ts`, `keyboard.ts`, `documents.ts` (4 host facades) + their justifying P10 comments.
**What:** the lint *already exempts* `js/lib/pc-os/` (verified, `lint-dom-ban.mjs:50`) — but the facades were written *as if* it doesn't, so they string-key `Reflect.get(globalThis,"localStorage")` and cast `globalThis as ThemeHost` purely to dodge an AST check that isn't even applied to them. Three facades use three different spellings of the dodge. **Fix:** confirm the exemption covers all four, then rewrite them to plain `globalThis.localStorage` / `globalThis.document.documentElement`, deleting the `EventHandler`-shaped host interfaces, the casts, and the oxlint-disables. A shared `hostLocalStorage()` helper removes the fourth copy. **Effort: ~1 hr.**

### RF-6 — A "JSX-only UI" lint: no call-form widget construction, no helper-returns-WidgetTree
**Kills:** **P6** across ~30 files (the largest behavioral class) and prevents regression.
**What:** `.tsx`/UI files build UI with `Box({...})`/`Window({...})` and define `function foo(): ElementSpec`/`WidgetTree` helpers. Two files contain **zero JSX** (`specpage`, `widget-spec`); `dialog.ts`/`dialog-host.ts` are `.ts` files building UI (wrong artifact type). **Fix:** add an AST lint that flags (a) calling a capitalized widget identifier as a function in a UI file, and (b) a function whose return type is `ElementSpec`/`WidgetTree`. Rename `dialog.ts`→`dialog.tsx`, `dialog-host.ts`→`dialog-host.tsx`, `desktop.ts`/`desktop-shell.ts`→`.tsx`. Then convert per-file (the lint makes it mechanical). **Effort: lint ~2 hrs; per-file conversion is the bulk of the rework but now gated.**

### RF-7 — Comment-policy lint: strip history/phase/migration narration
**Kills:** **P10** across ~55 files (the single most prevalent pattern; comment-to-code ratios of 40–55%).
**What:** pervasive "was X now Y", "(was …)", "Phase N / Task M", "Lessons-from-v1", "the legacy path was removed", and walls re-stating the line below. **Fix:** a lint (or one mechanical sweep) flagging the banned phrase-set + phase tags; replace with present-tense TSDoc on exports. This alone removes a large fraction of the 316 total line-count. **Effort: ~3 hrs sweep** (low-risk, no behavior change).

### RF-8 — Enforce recipes for multi-variant styling (+ reconcile the recipe API name)
**Kills:** **P5** across ~24 files; fixes the missing `:focus`/`:active`/`:disabled` parity holes (**P11**) at one site each.
**What:** clusters of `const FOO_STYLE: StyleObject` with `...spread` variant composition instead of `recipe()`. Also: the shipped API is `defineRecipe`/`baseStyle`/`defaultProps`, but CLAUDE.md documents `recipe`/`base`/`defaultVariants` — a consumer following the doc won't compile. And `recipe.ts` ships a dead, untested `compoundVariants` path. **Fix:** (a) reconcile the API name (pick one, fix the other); (b) remove or test `compoundVariants`; (c) move the recurring variant clusters (button/menu/sidebar/tree/list-tile/tool-button states) into recipes, adding the missing `:focus`/`:active`/`:disabled` states *while there* (this folds in ~8 recipe-layer P11 blockers); (d) lint a ceiling on module-scope `StyleObject` consts per file. **Effort: ~3–4 hrs.**

### RF-9 — Owner for chrome reactive effects (the P9 blocker)
**Kills:** the `clock.tsx` blocker (dead effect → leak), the `window.tsx` path-dependent-owner risk, and the `escape-probe` leaked handler.
**What:** chrome realized outside a Solid render owner has `createEffect`/`onCleanup` with no owner → permanent leaks. `mountWidget`/the host-mount path must establish an owner (createRoot) so chrome effects and their cleanups are real. **Fix:** ensure every host-chrome mount runs inside a `createRoot`, and route `pushHandler`/listener registration through `onCleanup`. **Effort: ~1–2 hrs.** Also fixes the `list-view.tsx` listener/RO leak as a consequence.

### RF-10 — Shared util module for path/format/Intl helpers + a typed VFS facade
**Kills:** **P3** + **P4** for the duplicated formatters (`formatBytes`×3, `basename`/`dirname`/`parentOf` scattered, MONTHS/DOW, `isCtx2D`, the inlined SHA-256) and the repeated `as FsEntry[]`/inline `{name,type?}` VFS re-narrowing (**P8**).
**What:** hoist `basename`/`dirname`/`parentOf`, `formatBytes`, and an Intl-backed date/time formatter to a shared `js/lib` util; replace clock's hand-rolled MONTHS/DOW + 12h math with `Intl.DateTimeFormat`; ship a typed VFS facade (or `.d.ts`) so consumers stop casting `unknown`→`FsEntry[]`. **Effort: ~2–3 hrs.**

---

## 6. Recommended rework order (worst-first; enablers before dependents)

**Phase A — foundational enablers (do these first; they unblock everything else):**
1. **RF-1** (Solid typing + reactivity module-map) — unblocks deleting wrappers in every app/widget.
2. **RF-4** (one SES loader) — highest risk-reduction; also unblocks the `load-chrome.ts` rewrite.
3. **RF-3** (data-* first-class + lint) — unblocks the P7 sweep across 20 widgets.
4. **RF-2** (typed DrawSurface + reactive canvas) — unblocks every canvas app and fixes the `entries.ts` blocker.
5. **RF-5** (pc-os lint exemption) + **RF-9** (effect owner) + **RF-10** (shared utils) — small, independent, high-yield.
6. **RF-6** + **RF-7** + **RF-8** (the three lints: JSX-only, comment-policy, recipe-enforcement) — land the lints so the per-file rework is gated and can't regress.

**Phase B — the rewrites, worst-first (now that enablers exist):**
7. **System chrome with the deepest parity holes:** `desktop.ts`, `desktop-shell.ts` (0-JSX + 7-system / gutted-Start-menu parity gaps), then `window-manager/index.ts` (maximize-desync + off-screen-drag blockers).
8. **Taskbar imperative-DOM rewrites:** `tray.tsx` (dead EQ bars), `quick-launch.tsx`, then the `needs-rework` task-* units.
9. **The two biggest pc-ui-dom widget rewrites:** `folder-view.tsx`, `window.tsx` (both consumed everywhere — fix once, many consumers benefit).
10. **App rewrites by parity severity:** `text/index.tsx` (no editor/collab/multi-window — the largest single gap), then `clock` (app + taskbar), then the 0-JSX `specpage`/`widget-spec`, then `widget-gallery/entries.ts`.
11. **pc-os UI artifact-type fixes:** `dialog.ts`→`.tsx`, `dialog-host.ts`→`.tsx`, `files.ts` (60%-under-v1 + JSX).

**Phase C — the widget/recipe `needs-rework` long tail:** sweep the remaining P7/P5/P10/P11-state widgets and recipes (now mostly mechanical post-lint), fixing the missing `:focus`/`:active`/`:disabled` recipe states and the fabricated-provenance comments as you touch each.

**Phase D — verify:** re-run the three mechanical visual checks (computed pixel-overlay diff, element-rect measurement, spurious-artifact scan) per the port-completeness gate after each rewrite — regressions hide in the fixes themselves (the red-dot regression precedent).

> **Throughout:** treat each rewritten file as a v1→v2 *port*, not a slice — run the Port-Parity Audit (`divergent + missing + faked = 0`) before calling any surface done. The 38 blockers include several **faked** behaviors (dead EQ bars, blank canvas, "frames an iframe" lie, hardcoded hostname, dead Start-menu rows) that a pixel-diff alone will not catch.
