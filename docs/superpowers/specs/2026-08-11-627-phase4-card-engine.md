# #627 Phase 4: card-engine DOM half → the `CardTable` toolkit widget

Design doc for the card-engine leg of epic #627 Phase 4 (ticket #864).
Reviewed by Eric before any phase code lands (epic decision 4, review-before-code).

## Context

`js/card-engine/` (~1,100 lines, 9 modules) is a shared library with a DOM
half and a pure half. The DOM half — `card-el.ts`, `pile.ts`, `dnd.ts`,
`anim.ts`, plus one `HTMLElement` field in `types.ts` — is what keeps 8 app
files fenced in `tsconfig.drivers.json`: the two hearts drivers and the six
solitaire drivers (window + 4 games + games/types). The pure half — `deck.ts`,
`history.ts`, `persist.ts`, `sfx.ts` — already goes through the `app-state`
storage seam and stays.

Today's structure also has a **backwards type leak**: `deck.ts`, `card-el.ts`,
`dnd.ts`, and `persist.ts` all import their types from
`apps/solitaire/games/types.ts` (an app file), which itself re-exports from
`js/card-engine/types.ts` and layers `DndOpts`/`CardsMeta` on top. The port
untangles this: all shared vocabulary lives in the engine/widget, apps import
downward only.

## Decision 1 — scope: a toolkit widget, not a platform capability

**Recommendation: one `CardTable` widget in `sdk/gui/card-table.ts`.**

Cards are UI — a retained scene of styled, animated, draggable elements —
not an environment capability like pointer-lock or storage. Everything the
DOM half does is already expressible through the platform `El` handle the
toolkit is built on: `onPointerStream` (drag), `animate` (FLIP), `measure` /
`elementUnderPoint` (hit-testing), `adoptWhenRooted` (the micro-sheet). No
new `sdk/platform/` surface is needed. Precedent: `DataTable` (wraps the
table-grid engine), `Tree` (owns its node DOM + dnd).

**One widget, not a `Card`/`Pile` widget composition.** Cards are absolutely
positioned siblings that migrate between piles, share a global z-order, and
animate across pile boundaries (deal from stock, waterfall on win). Modeling
each card as a widget in the view tree would churn identity on every move and
fight the FLIP animations. The `CardTable` owns board + piles + cards + dnd +
animation internally via `El`; apps talk to it in ids and coordinates.

## Decision 2 — the widget owns the pile model

Today the `Pile.cards` arrays ARE the game state, shared between rules code
and DOM code. The port keeps that single-source-of-truth shape but moves it
behind the widget: **`CardTable` holds the authoritative pile-contents model**
(which card is in which pile, in what order, face-up or down), and games read
it through typed accessors instead of touching elements.

This preserves the saved-game format for free: `snapshot()` returns the same
`Record<pileId, {id,suit,rank,faceUp}[]>` shape the games serialize today, so
`persist.ts` and existing saves are untouched.

Game-specific state beyond pile membership (Hearts' scores/tricks/pass
direction/phase, Pyramid's matched count) stays in the game modules as plain
data — none of it is presentation.

## Decision 3 — the typed event surface (epic decision 5)

No DOM event type crosses upward. The widget surfaces **value events** and
takes **predicates over pure data**, modeled on `PointerSample` /
`onDragDelegated`:

```ts
// sdk/gui/card-table.ts — the app-facing vocabulary (all pure values)
export type CardId = string;
export type PileId = string;
export type Suit = "♠" | "♥" | "♦" | "♣";
export interface CardSpec { id: CardId; suit: Suit; rank: number; faceUp: boolean }
export interface PileSpec {
  id: PileId; type: PileType; x: number; y: number;
  fan?: number; fanX?: number; maxHeight?: number; label?: string; labelIcon?: string;
}
export interface CardMove { cards: CardId[]; from: PileId; to: PileId }
export interface CardTap { card: CardId; pile: PileId; index: number }

class CardTable extends Widget {
  // board
  boardSize(w: number, h: number): this;
  setPiles(specs: PileSpec[]): void;              // (re)build the layout
  place(pile: PileId, cards: CardSpec[]): void;   // set contents, no animation (restore)
  // reads (games' rules run on these — never on elements)
  cardsIn(pile: PileId): readonly CardSpec[];
  topCard(pile: PileId): CardSpec | null;
  snapshot(): Record<PileId, CardSpec[]>;         // === today's persisted shape
  // commands (each returns a promise that resolves when the motion settles)
  moveCards(cards: CardId[], to: PileId, opts?: { animate?: boolean }): Promise<void>;
  flip(card: CardId, faceUp: boolean, opts?: { animate?: boolean }): Promise<void>;
  dealSequence(steps: { card: CardId; to: PileId }[], from: PileId): { cancel(): void };
  setCardState(card: CardId, state: "selected" | "covered" | "raised", on: boolean): void;
  shake(card: CardId): void;
  fadeOut(card: CardId): Promise<void>;
  winWaterfall(cards: CardId[]): Promise<void>;
  // rules the widget consults during a drag (pure in, pure out)
  canDrag(fn: (card: CardTap) => CardId[] | null): this;   // null = tap-only
  canDrop(fn: (cards: CardId[], from: PileId, to: PileId) => boolean): this;
  // value events out
  onMove(fn: (m: CardMove) => void): this;        // a legal drop committed
  onTap(fn: (t: CardTap) => void): this;
  onDoubleTap(fn: (t: CardTap) => void): this;
  onPileTap(fn: (pile: PileId) => void): this;    // stock click / empty-pile click
}
```

The dnd feel constants (`DRAG_THRESHOLD = 4`, `DOUBLE_TAP_MS = 280`), the fan
defaults per pile type, `CARD_W/CARD_H`, and the snap-back/shake/sfx-on-drop
behavior move into the widget verbatim — zero behavior change is the bar.
On a committed drop the widget updates its own model *and* emits `onMove`;
games react (push undo, check win, trigger follow-up flips) rather than
mutating pile arrays themselves.

**Pure geometry module:** the slot/fan/footprint math (`pileSlotPos`,
`effectiveFan`, `nextSlotRect`, `pileFootprintRect`, hit-pile selection)
extracts to `sdk/gui/internal/card-table-geom.ts` — browser-free, bun-tested. It's the
part of the engine where a regression is subtle (Spider's compressed fan,
Klondike's face-down fan), so it gets real unit tests for the first time.

## Decision 4 — games become pure rule modules

The `GameModule` contract v2 (in `apps/solitaire/games/types.ts`, now
DOM-free):

```ts
export interface GameModule {
  MIN_W?: number; MIN_H?: number;
  mount(table: CardTable, ctx: GameCtx): GameHandle;   // was (board: HTMLElement, ctx)
}
```

Each game keeps its structure — build piles, deal, rules, undo, serialize —
but every element touch becomes a widget call:

- `boardEl.querySelector('.card[data-id=…]')` + style surgery → `moveCards` /
  `flip` / `setCardState` by id.
- `makeDnd({board, canDrag, canDrop, onCommit, …})` → `table.canDrag(…)
  .canDrop(…).onMove(…).onTap(…).onPileTap(…)`.
- Klondike's staggered deal parks cards at the stock and animates each to its
  slot → `dealSequence`.
- Pyramid's covered/selected classes and Hearts' raised-card class →
  `setCardState`.

**The two `-window.ts` drivers dissolve.** `solitaire-window.ts` keeps its
orchestration (game switching, persist, resume toast, difficulty) but loses
all DOM: the board host `Box` is replaced by a `CardTable` built in the view,
the duplicated board CSS dies (next section), and the stats popover becomes
toolkit widgets (an absolutely-positioned panel over the board, driven by a
signal — same shape as any `bindVisible` overlay). Ditto `hearts-window.ts`;
Hearts' status line, pass button, score block, and match-over modal are plain
panels/buttons and become widgets in `view.ts`. What remains of each driver
merges into `index.ts`/`view.ts`/`store.ts` — the driver files are deleted,
not wrapped (final-state rule 1).

`hearts.ts` (829 lines) is the biggest single file: its game logic (trick
rules, AI opponents, scoring, passing) is already pure and survives verbatim;
its rendering/interaction half maps onto the same widget calls as solitaire.

## Decision 5 — animation + CSS ownership

- **FLIP moves, card flips, shake, fadeOut** ride `El.animate` inside the
  widget, gated by the toolkit's existing central `prefers-reduced-motion`
  seam (`sdk/gui/toolkit.ts`) — the engine's private `matchMedia` check dies.
- **The win waterfall** (rAF physics loop) is widget-internal; `El` already
  exposes what it needs (`measure`, style writes). Reduced motion skips it,
  as today.
- **The card/pile CSS** becomes the widget's `rootCss` micro-sheet — the
  legitimate toolkit-tier use per `.claude/rules/gui-apps.md`. Today that
  sheet exists as two ~verbatim copies (`SOLITAIRE_CSS` in
  solitaire-window.ts, `HEARTS_CSS` in hearts-window.ts); the port collapses
  them to one. App-specific rules (Hearts' overlays, the stats panel,
  pyramid-status) become fluent widget styles in the views — app-level CSS
  stays zero.

## Decision 6 — the pure half stays in `js/card-engine/`, cleaned

`deck.ts`, `history.ts`, `persist.ts`, `sfx.ts` stay where they are — they're
app-domain services (RNG, undo stacks, save slots, sounds), not toolkit
material, and Solitaire + Hearts share them. Three cleanups ride along:

1. **Type direction fixed**: `js/card-engine/types.ts` becomes the single
   pure vocabulary (Card/Suit/PileType — `Pile.el` and the `Pile` interface's
   DOM-era shape are gone; pile identity is the string id). The engine modules
   and `games/types.ts` import from it; nothing in `js/card-engine/` imports
   from `js/apps/` anymore (`CardsMeta` moves into `persist.ts`, its natural
   home).
2. **`sfx.ts` loses `window.AudioContext`**: it routes through the shared
   `js/audio` seam (`getAudioCtx`/`ensureAudio`), which is both the project
   rule and necessary — once the games are nodom-registered, `sfx.ts` compiles
   as a transitive import under the no-DOM lib and a bare `window` global
   would fail the gate.
3. **Sounds stay game-triggered** (`sfx("deal")` on deal, etc.); the widget
   plays only the drop/invalid cues it owns today via a `sounds` hook the app
   passes in (`new CardTable().sounds(sfx)`) — the toolkit must not import an
   app-domain audio module.

## File plan

| File | Fate |
|---|---|
| `sdk/gui/card-table.ts` | **new** — the widget (absorbs card-el/pile/dnd/anim) |
| `sdk/gui/internal/card-table-geom.ts` (+ `.test.ts`) | **new** — pure slot/fan/hit math, bun-tested |
| `js/card-engine/{card-el,pile,dnd,anim}.ts` | **deleted** |
| `js/card-engine/types.ts` | pure vocabulary only (no `el`, no `HTMLElement`) |
| `js/card-engine/{deck,history,persist,sfx}.ts` | stay; import-direction + `window.AudioContext` cleanups |
| `apps/solitaire/games/{klondike,freecell,spider,pyramid}.ts` | ported to `CardTable`; → `tsconfig.nodom.json` |
| `apps/solitaire/games/types.ts` | GameModule contract v2, DOM-free; → nodom |
| `js/apps/solitaire/solitaire-window.ts`, `js/apps/hearts/hearts-window.ts` | **deleted** (merged into index/view/store) |
| `apps/hearts/hearts.ts` | rules survive verbatim, rendering → widget calls; → nodom |
| `tsconfig.drivers.json` | −8 entries, same commit (final-state rule 2) |

Ledger: 34 → 26. Nothing new gets fenced.

## Behavior-preservation contract

Same games, same rules, same drag feel (threshold, double-tap window,
snap-back), same fans and board layouts, same animations (stagger timings,
FLIP easing, waterfall physics), same sounds, same persisted format (existing
saved games load), same reduced-motion behavior. Proven by the ticket's
verification bar: four gates, repo visual harness against an `origin/main`
worktree with pinned deals, real Playwright pointer drags (legal move,
illegal snap-back, undo, full deal, win animation), R2 screenshots with plain
labelled links.

## Open questions for Eric

1. **Widget vs platform capability** — this doc says widget family
   (`CardTable` in `sdk/gui/`). Confirm.
2. **One widget vs Card/Pile composition** — this doc says one `CardTable`
   owning the scene. Confirm.
3. **Driver-file dissolution** — solitaire-window.ts/hearts-window.ts deleted
   with their orchestration merged into index/view/store, rather than kept as
   DOM-free "coordinator" files. Any preference?
