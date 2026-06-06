# pc-ui v2 — MASTER PLAN

**The single "start here" file.** It supersedes the scattered harness task list
(`#21`–`#82`, now cleared). It holds: why the prior "done" claims can't be trusted,
the mechanical GATE that makes "done" actually mean done, every piece of work left,
and the gated workflow that drives it. A cold-start agent (or `scripts/wf/parity-remediation.js`)
should be able to read THIS FILE plus the per-surface reference docs and proceed with
zero conversation context.

> Branch `v2` → draft PR #71 → `main`. v1 truth lives in `legacy/` and on `origin/main`.
> Going-forward tree: `js/{runtime,chrome,apps,ui,platform}`. Last refreshed 2026-06-06.

---

## 0. The three laws (read before any work)

1. **v1 is the truth for look AND behavior. Match it EXACTLY — never "improve."** v1
   runs in `legacy/` and on `origin/main`. A v2-only addition is a defect: log it to
   `v2-accidental-improvements.md` and remove it (don't silently keep OR silently delete).
2. **A surface is DONE only when it passes THE GATE (§2) — mechanically, not by eye.**
   Functional-green + one eyeballed screenshot is NOT parity. That conflation is the whole
   reason this plan exists.
3. **Port from v1 SOURCE; never invent.** If v1 has a template/CSS/JS for a surface, the v2
   is a translation of it. Inventing a surface from a mental image is how the dial-up modal
   shipped "totally different."

---

## 1. Why we're here — the failure (the honest mistakes catalog)

The v2 architecture is sound and settled. The **implementations were declared "parity"
without the implementation ever being compared to v1 mechanically.** Concretely, what went
wrong this project — audit for every one of these on every surface:

| # | Mistake | Evidence | The rule that now prevents it |
|---|---|---|---|
| M1 | Declared "✅ parity" off **functional verify + ONE v2 screenshot**, never running a computed v1 pixel overlay | 16 apps marked "✅ parity" in STATUS.md; stickies/dial-up/taskbar all wrong | GATE §2 G2 (pixel overlay) is mandatory + scripted |
| M2 | Claimed a **"green" pixel comparison that was never run** (no v1 ref existed for the surface) | stickies — there was no v1 stickies ref; I asserted parity anyway | GATE §2 G1: missing v1 ref = HARD FAIL |
| M3 | **Invented** a surface instead of porting v1 source | dial-up modal built from imagination, "totally different" from v1 | Law 3; GATE §2 G5 (ported-not-invented) |
| M4 | **Guessed icon names** instead of reading v1's manifest | groove (`px-music` vs v1 `px-keyboard-music`) + page/tasks/glyphs | GATE §2 G4 (icon audit, scripted vs v1 manifests) |
| M5 | Trusted a **partial** check (element-measure on a few elements) as full parity | stickies element-measure "passed" while the note looked like ass | GATE = ALL of G1–G6, not any one |
| M6 | **No interaction coverage** — pixel-clean but behaviorally dead | tray context menus absent; quick-launch no-op click; menu behind the bar | GATE §2 G6 (exercise EVERY control incl. right-click) |
| M7 | **Human-readable keys** for identity | launch-dedup keyed on `title` not `appId` → window stacking | CLAUDE.md "Keys MUST be machine-readable stable ids" |
| M8 | **`dispatchEvent` false-greens** in verification | scrim-dismiss shipped non-working; synthetic click ≠ real pointer chain | memory `verify-clicks-with-real-mouse-not-dispatchevent` |
| M9 | **Reactive-list false-greens** (asserted node identity, not state movement; single-instance hid re-entrancy) | `#54` | memory `verify-reactive-lists-multi-instance-and-ping` |
| M10 | **Commit-completeness trap** — gates run on the working tree; committing by path omitted an interdependent file → broken deploy that passed every local check | `dataAriaAttrs`; `Z.saver` | committed-subset build before push |
| M11 | **pc-os facade host-object leaks** | keyboard/canvas facades re-leaked raw Event/ctx | no DOM-lib type in `pc-os/**` exports; reuse the inert projection |
| M12 | **Backward-compat cruft** (dual paths / "migrate later") | left a pc-ui barrel re-export "for now" | CLAUDE.md "NEVER maintain backward compatibility — fix forward" |
| M13 | **Left scratch garbage** mixed with real work | ~60 scratch `.mjs` + 324 scratch PNGs in `scripts/visual/`; test-fixture apps mixed into `js/apps/` | §6 hygiene + this cleanup |

The meta-lesson: **a self-graded "looks done" is worthless.** Every "done" must be gated by
a script (mechanical) and a separate adversarial reader (assume-wrong). That is §2 + §7.

---

## 2. THE GATE — what "done" means for a v1→v2 surface (non-negotiable)

A surface passes ONLY when **all six** are green, measured against **live v1** (the
`origin/main` worktree at `.git/parity-v1-wt`, served on `:8098`; v2 on `:8099`). No
partial pass. No eyeballing. The detailed procedure is `port-parity-audit-procedure.md`;
this is the enforcement contract.

- **G1 — v1 reference EXISTS.** Capture the surface from live v1 (`ref-v1.sh` apps /
  `ref-v1-chrome.sh` chrome / a dialog/menu opener). **A missing ref is a HARD FAIL** — you
  may not "compare" against nothing (M2).
- **G2 — Pixel overlay at MATCHED dimensions.** Render v1 and v2 at identical dims + identical
  seed/state; `scripts/visual/png-diff.mjs`. Every non-matching pixel cluster is a
  defect-until-explained — fix it or name its gated deferral. Regression floor: diff-% may not
  exceed the last committed baseline.
- **G3 — Element measurement.** `getBoundingClientRect` + computed style for key elements on
  BOTH sides; compare width/height/x/y/padding/font/color/glyph-size to the pixel (tolerance
  ≤1px box, exact color/font). "It renders" ≠ "right size/position/color."
- **G4 — Icon audit.** Every manifest icon AND in-surface glyph equals v1's, checked against
  v1's manifest/source by script (not by eye). (`px-` prefix is cosmetic — the resolver strips it.)
- **G5 — Ported-not-invented.** If v1 has template/CSS/JS for the surface, the v2 is a
  translation of it (cite v1 `file:line`). No invented layouts.
- **G6 — Interaction e2e (real input).** Exercise EVERY interactive element with **real**
  `page.mouse`/`page.keyboard` (never `dispatchEvent` — M8): click each button/icon, right-click
  each surface, open each menu + select each item, drag each draggable; assert the action fires,
  the result is correct, and the element is not z-occluded.
- **G7 — code gates (always-on).** A surface does not commit unless `bunx tsc --noEmit` is 0,
  `bun run lint` (oxlint + lint-dom-ban) is clean, and `bun test` is 0-fail — AND, if the fix
  touched any `pc-os/**` facade or other SES-boundary file, `node scripts/visual/escape-e2e.mjs`
  reports **ALL BLOCKED**. (These are the CLAUDE.md gates; the visual G1–G6 are on top of them.)

**Verdict object** (what the gate emits per surface, what the COMMIT conditional reads):
`{ surface, refExists, diffPct, clusters[], elementMismatches[], iconMismatches[], invented[],
deadInteractions[], pass }` where `pass = refExists && diffPct<=baseline && clusters.every(explained)
&& elementMismatches==0 && iconMismatches==0 && invented==0 && deadInteractions==0`.

**Tooling that already exists** (extend, don't reinvent): `scripts/visual/parity.mjs`
(matched-dims v1-vs-v2 overlay for apps + chrome), `png-diff.mjs` (pixel), `parity-measure.mjs`
(element rects/styles), `shoot-windows.mjs`/`shoot-chrome.mjs` (capture), `ref-v1*.sh` (v1 refs).
The gap to close: wire these into one `parity-gate.mjs <surface>` that emits the verdict JSON
+ extend coverage to dialogs/menus/the dial-up modal/widgets (not just the 7 apps parity.mjs
covers today).

---

## 2.6. Infra prerequisites — BUILD FIRST (Eric, 2026-06-06)

Some surfaces can't reach full parity without platform/registry/boot infra that doesn't
exist yet — and the per-surface workflow was *discarding* their partial progress every run
(the stickies attempt got to 3.2% then was thrown away because the gate can't pass an
infra-blocked surface). DECISION (Eric): **build the infra FIRST** (deliberate, gated, hand-
built — it's entangled cross-file work, not a fan-out), then surfaces reach full parity in
one clean pass. Blockers found so far (from the stickies audit; extend as other audits run):

- [x] **Welcome-sticky boot seed** — DONE (2026-06-06). `js/runtime/boot/system-defaults.ts`
  (v2 system-defaults, host-realm) seeds `/Home/Library/Stickies/Welcome` on first boot, called
  from boot after `initVFS`. Took stickies 8% → 5.77%; welcome content + width now match v1.
- [ ] **WM active-state offset** (the residual stickies 5.77% — was "WM frame-ref API").
  **ATTEMPT #2 2026-06-06 — BEHAVIOR works, one box-model bug left; in `git stash@{0}`
  (recoverable, on top of attempt #1's plumbing).** Live-verified: the titlebar toggles
  (shown active / hidden inactive — the chrome ALREADY does this at window-chrome.tsx:407
  `&[data-sticky]:not([data-active]) [data-titlebar]{display:none}`), the **bottom edge stays
  pinned (314 in test), delta 14**. `setRollup` shifts `top + (readGeometry.top)` and `height
  (readGeometry.height || measure())` on activate/deactivate + register. **THE ONE REMAINING
  BUG:** a +14 absolute offset — setting inline `height:220px` renders 234 (active) / `206`→220
  (inactive), i.e. the titlebar/border sits OUTSIDE the content-box height, so v2 is 14px taller
  than v1 (v1 inactive 206 / active 220; v2 inactive 220 / active 234). Untangle the sticky
  height-semantics: the Window `height` prop must be the FRAME TOTAL (titlebar+body), and the
  shift must account for the titlebar being outside the set content height (box-sizing) — OR set
  `box-sizing`/the body height so inline-height == rendered-height. THEN the gate-state-control
  (capture INACTIVE to match v1's ref). Needs a fresh focused session (box-model, not marathon-tail).
  Original plumbing note (still true): the prop flows correctly — inert Window prop
  `inactiveRollupTop?: number` (stickies 14) flows `WindowProps` → `window.tsx` entry →
  `WindowEntry` cleanly (verified at runtime: `rollup=14` reaches the WM entry). What the simple
  "shift top/height on activate/deactivate" design got WRONG (live-debug findings):
  1. **The frame height is content-driven, not an explicit `style.height`** — `WindowHandle.readGeometry()`
     returns `height:""` (only `top`/`left` are set inline; the height comes from the body/layout).
     So `parseFloat(height)=NaN` and the shift no-ops. Must use `measure()` (laid-out rect) for the
     height, and decide whether forcing an explicit frame height is even right for a content-sized note.
  2. **Geometry shift alone does NOT hide the titlebar** — shrinking the frame from the top just makes
     a shorter window with the titlebar still showing. v1 ALSO hides the titlebar element when inactive
     (the `.active`-gated chrome) and shifts geometry to keep the body in place. So this needs a
     titlebar-visibility toggle, not just a geometry delta.
  3. **The sticky's active-state isn't tracked in the launch path** — `data-active` was `null` on the
     sticky throughout the test (launch didn't activate it; a synthetic click didn't either). So
     `activate()`/`deactivate()` transitions (where the roll-up would hook) never fired. Need to confirm
     how/when a sticky becomes active and that real focus drives the transition.
  REAL SHAPE: it's titlebar-visibility (emotion, `data-active`-gated) + a `measure()`-based geometry
  compensation + correct active-state wiring — a focused investigation of the sticky sizing+activation
  model, NOT a 4-file mechanical shift. The VERIFY gotcha still holds (v1's ref is the *inactive*
  260×206 note → the gate must capture both sides in the same active-state). Lowest priority of the
  infra items; it's stickies-only polish (the other infra items below are general). Recover the
  plumbing from `stash@{0}` when doing it for real.
- [ ] **Registry `creates:` + desktop "New X"** — right-click "New Sticky" w/ cursor placement.
- [ ] **URL-scheme dispatch (`openUrl`)** — app schemes + startup shim (mail/surf/collab too).
- [ ] **`openFile(entry)` cross-app open** — open a file in its owning app (Filer + stickies).

The stickies stash (`git stash@{0}`) holds banner + chrome-formula work to fold in once the
WM frame-ref infra lands. Then stickies (and other infra-blocked surfaces) finish cleanly.

## 3. WORK — Part A: RE-AUDIT every already-"ported" surface (after the infra prereqs)

Eric: *"the workflow probably should run for everything already ported to v2 because a lot was
probably missed."* Right — STATUS.md marks all 16 as "✅ parity" but that was never gated. Treat
**every one as unverified** until it passes §2. Worst-first (stickies was visibly wrong, so the
others are suspect).

**Apps (16):** `stickies, paint, groove, flick, calendar, viewer, glyphs, tasks, page, text,
filer, mines, clock, calc, starfield, widget-gallery`.
Per-app reference contracts already exist for some: `filer/text/calendar/viewer/stickies`
parity audits/specs — re-run their gate, don't re-derive the contract.

**System chrome:** `taskbar` (audit found ~54% real parity once — `taskbar-parity-audit.md`),
`Start menu`, `desktop` (icons + wallpaper + marquee), the **dial-up modal** (just re-ported —
`network-chrome.tsx` — but never gated vs v1), the **tray** (icons + context menus + attention).

**Floating surfaces:** alert/confirm/prompt/custom **dialogs**, **context menus**, the
**file picker**, **properties**, **quick-look**, **run dialog**, **share dialog**. (v1 sources
under `legacy/` — `dialog.js`, `menu.js`/`context-menu.js`, `file-picker.js`, etc.)

**Widgets:** the 39 pixel-parity widgets via the widget-gallery harness
(`scripts/visual/widgets/parity.mjs`) — re-run, every widget vs its v1 gallery render.

> Output per surface: a `<surface>-parity-audit.md` with the matched/divergent/missing/faked
> punch-list (§7), every row fixed or gated, ending in a green §2 verdict. Commit per surface.

---

## 4. WORK — Part B: PORT the remaining v1 apps (after Part A)

Authoritative ranked list + cap-gap map: **`app-port-backlog.md`** (18 recon'd apps, Tier 1/2/3
by blocking capability, Phase A–E order). The unbuilt v1 apps (in `legacy/apps/`, not yet in v2):

`mail, internals, sheet, scribe, cam, surf, server, wire, buzz, slide, butler, settings-*,
weave, sonar` — **non-games first**. Games (`tetris, snake, arkanoid, asteroids, invaders,
chomp, reversi, hearts, solitaire, cards, doom, pinball, pipes, turing, walls, conway,
mandelbrot, matrix`) + screensavers (`bouncing-logo, flying-toasters, snow, crosshair`) are
**LAST** (Eric). `egg` domain core is ported + parked (game).

Each port runs the FULL workflow: SPEC-FROM-V1 (two-column will-implement/deferred contract) →
build on conformant foundation → §2 GATE → adversarial. Highest-leverage missing caps that
unblock multiple apps: collab harness (`#35`), `wren` syntax (scribe), `media` (cam), `processes`
(internals). Most P2P caps (`pc-os/network`, audio, identity) already shipped.

---

## 5. WORK — Part C: architecture, caps, collab (as it blocks A/B)

- **`#39` chrome migration** — remaining host-realized chrome → no-DOM compartments
  (`wm-compartment-migration-plan.md`, `v2-renderer-architecture.md`). Desktop/taskbar/start
  done; menus/dialogs/popups are `#50`.
- **`#50` menus/dialogs/popups compartment-rendered** (`menu-dialog-migration-plan.md`,
  `float-window-unification-plan.md`). The platform-contract de-DOM (Stages 1–4) is **done**
  (`platform-rearchitecture-plan.md`, grandfather → 0); this is the chrome-side follow-on.
- **`#35` collab mock-transport harness** — unblocks Text/Paint share. Phase-4 prep.
- **`#33` pc-os service gaps** — fill caps as Part-B apps need them (`app-port-backlog.md` is
  the gap map). Every NEW facade: no DOM-lib type in its exported signature; project host objects
  to frozen inert values; add an escape-e2e probe vector for it.

---

## 6. WORK — Part D: hygiene (cold-and-clean)

- **Test-fixture apps separated from real apps — DONE** (commit on `v2`, 2026-06-06). The 41
  load-bearing fixtures (`*-probe` + `hello`/`hello-evil`/`specpage`/`widget-spec`) moved
  `js/apps/` → **`js/test-apps/`**. They still load by id (e2e scripts unchanged): `appRoot(id)`
  in `app-registry.ts` routes `-probe` ids + the 4 specials to `/js/test-apps/`, real apps (incl.
  parked `egg` + `widget-gallery`) to `/js/apps/`; the three compartment loaders use it. DOM-ban
  lint scopes `js/test-apps` like `js/apps`. `js/apps/` now holds ONLY the 17 real apps.
  Verified escape-e2e ALL BLOCKED + window-e2e green. **Rule going forward: a new test fixture
  goes in `js/test-apps/`, never `js/apps/`.**
- **Truth-up STATUS.md.** Its "✅ parity" column is AspIRATIONAL until Part A re-audits each.
  After each Part-A surface passes §2, flip its row to "✅ parity (gated <date>)" with the
  audit-doc link; otherwise mark "⚠ unverified".
- **Scratch discipline.** `scripts/visual/*.png|*.json|_*/|review*/|ref-v1/` are gitignored
  scratch — clean them at the end of a session; never let one-off `diag-*/verify-*/probe-*` `.mjs`
  accumulate (this session left 56). The committed tools are the named `*-e2e.mjs`/`parity*.mjs`.

---

## 7. THE WORKFLOW (how Part A + B get driven without slop)

`scripts/wf/parity-remediation.js` — a self-contained, resumable Workflow. For EACH surface it
runs the proven per-surface audit (`port-parity-audit.template.js` shape), then GATES the fix on
a mechanical verdict + an independent adversarial reader. Slop is impossible because "done" is a
JS conditional on the verdict, not an agent's opinion.

Per-surface pipeline (no barrier between surfaces — each flows independently):
1. **AUDIT** (opus, one per v1 source file when the surface spans several) — read v1 line-by-line,
   classify every unit **matched/divergent/missing/faked** with `file:line` on BOTH sides. Drive
   from v1 (enumerate v1's units, check v2 has each — never the reverse). Output the punch-list.
2. **FIX** (sonnet) — fix every divergent/missing/faked from v1 source. No invention. tsc/lint clean.
3. **GATE** (script, no LLM) — `parity-gate.mjs <surface>` → the §2 verdict JSON. Must be green
   (`pass=true`). A red verdict LOOPS BACK to FIX (bounded retries), never forward.
4. **ADVERSARIAL** (opus, independent — the load-bearing detector) — fed v1 source + the punch-list
   + the running app; assumes still-wrong, must refute. Re-derives the metrics, re-reads v1, hunts
   fakes/dead-interactions/spurious artifacts. Emits `{ verdict, fakesFound, deadInteractions,
   spuriousArtifacts, ruleCandidates }`.
5. **COMMIT** (script-gated conditional) — `if (gate.pass && adv.verdict==='clean' && adv.fakesFound==0
   && adv.deadInteractions==0)` then stage by explicit path + committed-subset build + commit + push;
   else surface the holes and loop back. Never an unconditional commit.

Order: **Part A worst-first** (stickies → chrome → other apps → dialogs/menus → widgets) → **Part D
hygiene** → **Part B** (tier order from the backlog) → **Part C** as it blocks. RULE-HARVEST: a
confirmed class-of-bug from any adversarial pass becomes a GATE lint (preferred) or a rule, landed in
the same commit.

Spawn discipline: ~5 LLM spawns per surface (audit, fix, adversarial + the 2 scripted steps). Never
run this (tree-MUTATING) concurrently with any tree-READING workflow — they share one git tree.

---

## 8. Execution order (the checklist to burn down)

- [x] **0. `parity-gate.mjs` built** (2026-06-06) — the deterministic G1+G2 gate: reads the v1
  ref (missing = HARD FAIL), launches v2 at matched dims, pixel-overlays, emits a verdict JSON
  (`refExists/diffPct/intrinsicMatch/diffPng/pass`), exits 0/1. Validated on **stickies → 8.00%
  diff, v2 220×180 ≠ v1 260×206, FAIL** (the real number my old "✅ parity" never produced).
  G3/G4/G6 stay with the workflow's audit/adversarial agents. TODO: extend capture to
  chrome/dialogs/menus (apps work today via `winRoot([data-wm-key])`).
- [ ] **A. Re-audit + fix the 16 apps** through the gate, worst-first. Per-surface commit.
- [ ] **A. Re-audit + fix chrome** (taskbar, Start, desktop, dial-up, tray) + **floating surfaces**
  (dialogs, context menus, file picker, properties, quick-look, run, share) + **39 widgets**.
- [ ] **D. Hygiene** — separate fixture apps out of `js/apps/`; truth-up STATUS.md per gated surface.
- [ ] **B. Port remaining non-game apps** (backlog tier order), each FULL-workflow + gated.
- [ ] **C. Architecture/caps/collab** (`#39`/`#50`/`#35`/`#33`) as they block B.
- [ ] **B (last). Games + screensavers.**

When every Part-A surface is gate-green and Part-B non-game apps are ported + gated, v2 is at v1
parity. Keep `port-parity-audit-procedure.md`, the per-surface audit docs, the parity infra, and
this file current as you go.
