// import "gui/card-table" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record CardMotionOptions {
  animate as Bool or Null
}

record CardRemoveOptions {
  fade as Bool or Null
}

record PileSpec {
  id as String
  type as "stock" or "waste" or "tableau" or "foundation" or "cell" or "pyramid" or "hand" or "trick"
  x as Num
  y as Num
  fan as Num or Null
  fanX as Num or Null
  maxHeight as Num or Null
  zBase as Num or Null
  label as String or Null
  labelIcon as String or Null
}

record PyramidLayout {
  clientW as Num
  spacingX as Num
  spacingY as Num
  top as Num
}

// Card games' table: `CardTable`, the retained scene of piles and cards with
// drag, deal, flip and win animations, and its `CardTableBar` of commands.
// The game's rules stay the game's: a press asks which cards lift, a drop
// proposes a move, and the game commits or refuses it.
class Cards {
  // The board's own padding (the classic `.solitaire-board { padding: 14px
  // }`), exported so a game centering on the board's client width (Pyramid)
  // can compute it deterministically instead of reading layout.
  static BOARD_PAD = 14

  // A card's height, in pixels.
  static CARD_H = 84

  // A card's width, in pixels.
  static CARD_W = 60

  // The pause between two cards of a deal, in milliseconds.
  static DEAL_STAGGER_MS = 35

  // How long a card's flip takes, in milliseconds.
  static FLIP_MS = 180

  // How long a card's move takes, in milliseconds.
  static MOVE_MS = 200

  // Makes the strip that goes across the top of a card game, over its table
  // (place it above the table in the window).
  static cardTableBar() as CardTableBar

  // Where the card at (row, col) sits in a centered card pyramid — row r
  // holds r + 1 cards, each straddling the two it covers, so consecutive rows
  // are offset by half a step.
  static pyramidSlotPos(layout as PyramidLayout, row as Num, col as Num) as CardSlotPos
}

// The strip across the top of a card game, over its table: the game's title
// or game buttons, a Spacer, then its commands. `cardTableBar()` makes one;
// `button(label)` adds a command to it.
class CardTableBar is Box {
  // Adds a command button reading `label` (or nothing yet: give it an icon or
  // bind its text) at the end of the bar, and returns it.
  button() as CardTableButton

  // Adds a command button reading `label` (or nothing yet: give it an icon or
  // bind its text) at the end of the bar, and returns it.
  button(label as String) as CardTableButton
}

// Where a card sits on the board, in pixels.
class CardSlotPos {
  // Its left edge.
  x as Num

  // Its top edge.
  y as Num
}

// A command on a card game's bar (New, Undo, Mute): a compact button with an
// accent border, larger text than a dialog's, the standard hover and press
// washes. `CardTableBar.button` makes one.
class CardTableButton is Button {
}

// A card game's table: piles, cards on them, and the gestures and motion of a
// card game — drag between piles, deal, flip, shake, the win waterfall. The
// table holds where every card is; the game decides what may move: a press
// asks `onDragRequest` which cards lift (`dragCards`), a drop proposes
// `onMove`, and the game commits it with `moveCards` or refuses it with
// `rejectMove`.
class CardTable is Box {
  // An empty table: give it `setPiles`, then `place` its cards.
  construct new()

  // The note shown while it has no piles ("" shows none).
  empty as String

  // The note shown while it has no piles ("" shows none).
  empty=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // The note shown while it has no piles ("" shows none).
  empty(text as String) as CardTable

  // The note shown while it has no piles.
  getEmpty() as String

  // Follows a signal of the note shown while it has no piles (see `empty`).
  bindEmpty(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as CardTable

  // Paints the table as green felt.
  felt() as CardTable

  // The answer to `onDragRequest`: these cards lift with the pointer.
  dragCards(ids as List(of String)) as CardTable

  // Refuses the move `onMove` proposed: the cards snap back with a shake and
  // the "invalid" cue.
  rejectMove() as CardTable

  // Clear the whole table for a fresh game mount: piles, cards, handlers,
  // sounds, status. Widget children (overlay panels) survive.
  reset()

  // (Re)build the pile layout. Removes existing piles AND cards (a new deal
  // starts clean) — but never the widget's other children.
  setPiles(specs as List(of PileSpec))

  // Remove every card element and empty every pile — piles/handlers stay
  // (hearts' new hand re-deals into the same table).
  clearCards()

  // Set a pile's contents authoritatively (create/adopt/re-home cards, apply
  // each spec's faceUp). `animate: true` FLIPs every listed card from its
  // current position to its slot (hearts' pass exchange); default teleports
  // (relayout) — restores, deals, resyncs. Cards previously in this pile but
  // absent from `cards` are orphaned untouched (a multi-pile exchange claims
  // them with subsequent `place` calls).
  place(pileId as String, cards as List(of CardSpec))

  // Set a pile's contents authoritatively (create/adopt/re-home cards, apply
  // each spec's faceUp). `animate: true` FLIPs every listed card from its
  // current position to its slot (hearts' pass exchange); default teleports
  // (relayout) — restores, deals, resyncs. Cards previously in this pile but
  // absent from `cards` are orphaned untouched (a multi-pile exchange claims
  // them with subsequent `place` calls).
  place(pileId as String, cards as List(of CardSpec), opts as CardMotionOptions)

  // The card `id` as it is now, or null.
  card(id as String) as CardSpec or Null

  // The cards on a pile, bottom first.
  cardsIn(pileId as String) as List(of CardSpec)

  // The card on top of a pile, or null when it is empty.
  topCardOf(pileId as String) as CardSpec or Null

  // Every card currently on the table, in creation order (pyramid's win
  // waterfall sweeps them all, stock and waste included).
  allCards() as List(of String)

  // The exact persisted-savegame shape: every pile's cards as plain specs.
  pileSnapshot() as Map(of String, List(of CardSpec))

  // Move cards (in order) onto `toPile`: splice from their current piles,
  // append, FLIP each to its new slot, relayout the vacated source piles.
  // Resolves when the motion settles. No sound — the widget's own "place" cue
  // belongs to the drag gesture, not to programmatic moves.
  moveCards(cardIds as List(of String), toPile as String)

  // Flip a card face-up/down. Animated: the classic two-half rotateY with the
  // face swapped at the midpoint; `animate: false` swaps instantly.
  flip(cardId as String, faceUp as Bool)

  // Flip a card face-up/down. Animated: the classic two-half rotateY with the
  // face swapped at the midpoint; `animate: false` swaps instantly.
  flip(cardId as String, faceUp as Bool, opts as CardMotionOptions)

  // Stagger-animate already-placed cards from `originPile`'s spot to their
  // slots — the deal. Cards are parked at the origin (z 999) first; each step
  // then FLIPs one card home. Returns a cancel fn. Under reduced motion the
  // whole deal settles immediately.
  dealAnimate(originPile as String, cardIds as List(of String))

  // Stagger-animate already-placed cards from `originPile`'s spot to their
  // slots — the deal. Cards are parked at the origin (z 999) first; each step
  // then FLIPs one card home. Returns a cancel fn. Under reduced motion the
  // whole deal settles immediately.
  dealAnimate(originPile as String, cardIds as List(of String), staggerMs as Num)

  // Stops a deal `dealAnimate` started; the cards not dealt yet stay at the
  // origin until the next layout.
  cancelDeal() as CardTable

  // Toggle a per-card presentation state class.
  setCardState(cardId as String, state as "selected" or "covered" or "raised" or "dragging", on as Bool)

  // Remove cards from the table (spider's completed runs, pyramid's matched
  // pairs — the latter with `fade: true` for the shrink-out).
  removeCards(cardIds as List(of String))

  // Remove cards from the table (spider's completed runs, pyramid's matched
  // pairs — the latter with `fade: true` for the shrink-out).
  removeCards(cardIds as List(of String), opts as CardRemoveOptions)

  // The invalid-drop wiggle (also used by spider's refused stock deal? no —
  // games trigger it explicitly where the classic engine did).
  shake(cardId as String)

  // The classic Windows-Solitaire winning waterfall: cards launch with random
  // horizontal velocity, fall under gravity, bounce off the board's bottom
  // edge, roll offscreen. rAF-driven (per-frame trajectories).
  winWaterfall(cardIds as List(of String))

  // The board's bottom-center status line (pyramid's win/lose text, hearts'
  // turn prompt). Empty string hides nothing — it's just empty text.
  setStatus(text as String)

  // A card was pressed: which cards does it lift? Answer with
  // `dragCards(ids)` (the card and those above it that move with it), or not
  // at all — then the press is only a tap. Without a handler no card drags.
  onDragRequest(fn as Fn(CardTap))

  // Cards were dropped on another pile: a proposal. The game commits it — its
  // undo snapshot first, then `moveCards(move.cards, move.to)` — or refuses
  // it with `rejectMove()`, and the cards go back. Nothing has moved in the
  // model when this fires.
  onMove(fn as Fn(CardMove))

  // A card was tapped (pressed and released without a drag).
  onTap(fn as Fn(CardTap))

  // A card was tapped twice in quick succession.
  onDoubleTap(fn as Fn(CardTap))

  // A press on a pile's empty frame (below its cards) — stock clicks.
  onPileTap(fn as Fn(CardTablePileTapEvent))

  // A pointerdown on a card, fired immediately (before any drag/tap
  // resolution) — hearts and pyramid act on press, not release.
  onCardPress(fn as Fn(CardTap))

  // The widget's own gesture cues ("place" on a committed drop, "invalid" on
  // a rejected one) — the game plays its sound for each.
  onSound(fn as Fn(CardTableSoundEvent))
}

// A pointer landing on a card — the value shape `canDrag`/`onTap`/`onPress`
// receive. `index` is the card's position in its pile at press time.
class CardTap(of T as CardTable) {
  // The card pressed.
  card as String

  // The pile it is on.
  pile as String

  // Its place in that pile, bottom first.
  index as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A committed drag-drop between piles, as the value event the widget emits.
class CardMove(of T as CardTable) {
  // The cards dropped, bottom first.
  cards as List(of String)

  // The pile they came from.
  from as String

  // The pile they were dropped on.
  to as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// One card, as pure data — the shared model AND serialization shape (games'
// saved-state snapshots are `Record<PileId, CardSpec[]>`, unchanged from the
// pre-widget format). `id` is stable ("spade-1-0") so undo/restore can target
// the same rendered card across state swaps. rank: 1..13 (A, …, J, Q, K).
class CardSpec {
  // The card's stable id.
  id as String

  // Its suit: ♠ ♥ ♦ or ♣.
  suit as "♠" or "♥" or "♦" or "♣"

  // Its rank, 1 (ace) to 13 (king).
  rank as Num

  // Whether its face shows.
  faceUp as Bool
}

// What a CardTable's PileTap event carries.
class CardTablePileTapEvent(of T as CardTable) {
  // A press on a pile's empty frame (below its cards) — stock clicks.
  pile as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a CardTable's Sound event carries.
class CardTableSoundEvent(of T as CardTable) {
  // The widget's own gesture cues ("place" on a committed drop, "invalid" on
  // a rejected one) — the game plays its sound for each.
  cue as "place" or "invalid"

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
