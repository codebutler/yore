// Hearts vs three AI opponents.
//
// Rules:
//   - 4 players: S (south, human), W, N, E (clockwise). Deal 13 each.
//   - Passing: 3 cards each hand. Cycle: left, right, across, keep.
//   - Lead is whoever holds 2♣. They must lead it.
//   - Must follow suit; if can't, may play anything (no hearts/Q♠ on first
//     trick unless your hand is all hearts/Q♠).
//   - Hearts can't be led until "broken" (a heart has been played as
//     a discard on a previous trick) unless your hand is all hearts.
//   - Q♠ = 13 points. Each heart = 1 point.
//   - Shooting the moon: take all 26 points → other 3 players each get 26,
//     and shooter gets 0.
//   - Match ends when any player hits 100. Lowest score wins.
//
// Layout (board = 720×480):
//   N hand                                    [trick: N S W E around center]
//   W hand                                    E hand
//   S hand (face-up, draggable)               score panel
//
// DOM-typed driver (`.claude/rules/gui-apps.md`'s `.hostEl()` seam): checked
// with the real `dom` lib by tsconfig.drivers.json, zero `any`. The
// card-engine modules it rides (deck/pile/card-el/anim/sfx) stay .js and
// untyped, so this file wraps each import with a small typed function at the
// seam rather than letting `any` leak into the game logic below.

import { makeDeck as makeDeckRaw, shuffle as shuffleRaw } from "../../card-engine/deck.ts";
import {
  makePile as makePileRaw,
  pushCard as pushCardRaw,
  relayout as relayoutRaw,
  relayoutAll as relayoutAllRaw,
  animateToSlot as animateToSlotRaw,
} from "../../card-engine/pile.ts";
import { setFaceUp as setFaceUpRaw } from "../../card-engine/card-el.ts";
import { moveTo as moveToRaw, MOVE_MS } from "../../card-engine/anim.ts";
import { play as sfxRaw } from "../../card-engine/sfx.ts";

// ── Domain types ──────────────────────────────────────────────────────

export type Suit = "♣" | "♦" | "♥" | "♠";
export type Seat = "S" | "W" | "N" | "E";
type PassDir = "left" | "right" | "across" | "keep";
type PassDirActive = Exclude<PassDir, "keep">;
type Phase = "idle" | "pass-select" | "pass-wait" | "play" | "over";

export interface Card {
  id: string;
  suit: Suit;
  rank: number; // 1..13 (1 = Ace, 11 = J, 12 = Q, 13 = K)
  faceUp: boolean;
}

interface Pile {
  id: string;
  type: string;
  el: HTMLElement;
  fan: number;
  fanX: number;
  cards: Card[];
  x: number;
  y: number;
}

interface TrickEntry {
  seat: Seat;
  card: Card;
}

interface Player {
  hand: Card[];
  score: number;
  takenThisHand: Card[];
}

export interface HeartsSavedState {
  scores: Partial<Record<Seat, number>>;
  handNum: number;
}

export interface HeartsCtx {
  history: {
    commit(snapshot: unknown): void;
    undo(): unknown;
    canUndo(): boolean;
    clear(): void;
    size(): number;
  };
  markDirty?(): void;
  onWin?(): void;
  onLose?(): void;
  restore?: Partial<HeartsSavedState> | null;
}

export interface HeartsHandle {
  id: string;
  label: string;
  unmount(): void;
  newGame(): void;
  undo(): boolean;
  serialize(): HeartsSavedState;
  canUndo(): boolean;
  minSize: { w: number; h: number };
}

// ── card-engine seam (untyped .js modules, wrapped once here) ──────────

function makeDeck(deckIdx: number): Card[] {
  return makeDeckRaw(deckIdx) as Card[];
}
function shuffle(cards: Card[]): Card[] {
  return shuffleRaw(cards) as Card[];
}

interface PileOpts {
  id: string;
  type: string;
  x: number;
  y: number;
  fanX?: number;
  fan?: number;
}
function makePile(opts: PileOpts): Pile {
  return makePileRaw(opts) as Pile;
}
function pushCard(pile: Pile, card: Card, board: HTMLElement): void {
  pushCardRaw(pile, card, board);
}
function relayout(pile: Pile): void {
  relayoutRaw(pile);
}
function relayoutAll(piles: Record<string, Pile>): void {
  relayoutAllRaw(piles);
}
function animateToSlot(pile: Pile, index: number): Promise<void> {
  return animateToSlotRaw(pile, index, MOVE_MS) as Promise<void>;
}
function setFaceUp(el: HTMLElement, card: Card, faceUp: boolean): void {
  setFaceUpRaw(el, card, faceUp);
}
function moveTo(el: HTMLElement, x: number, y: number): Promise<void> {
  return moveToRaw(el, x, y) as Promise<void>;
}
function sfx(cue: string): void {
  sfxRaw(cue);
}

// ── Constants ────────────────────────────────────────────────────────

export const MIN_W = 720;
export const MIN_H = 500;

export const id = "hearts";
export const label = "Hearts";

const SEATS: Seat[] = ["S", "W", "N", "E"]; // clockwise from south
const PASS_CYCLE: PassDir[] = ["left", "right", "across", "keep"];
// Direction maps: who does seat X pass to?
const PASS_TO: Record<PassDirActive, Record<Seat, Seat>> = {
  left: { S: "W", W: "N", N: "E", E: "S" },
  right: { S: "E", W: "S", N: "W", E: "N" },
  across: { S: "N", W: "E", N: "S", E: "W" },
};

export function mount(boardEl: HTMLElement, ctx: HeartsCtx): HeartsHandle {
  // Player state. hand: array of cards. takenThisHand: array of penalty
  // cards captured this deal. score: cumulative match score.
  const players: Record<Seat, Player> = {
    S: { hand: [], score: 0, takenThisHand: [] },
    W: { hand: [], score: 0, takenThisHand: [] },
    N: { hand: [], score: 0, takenThisHand: [] },
    E: { hand: [], score: 0, takenThisHand: [] },
  };
  let handNum = 0; // 0,1,2,3,...; passDir cycles
  let phase: Phase = "idle";
  let leadSeat: Seat = "S"; // whose turn to play next
  let trick: TrickEntry[] = [];
  let heartsBroken = false;
  const selected = new Set<string>(); // card ids selected for passing
  let passDir: PassDir = "left";
  let piles: Record<string, Pile> = {};
  let statusEl: HTMLDivElement | null = null;
  let passBtnEl: HTMLButtonElement | null = null;
  let scoreEl: HTMLDivElement | null = null;
  let pointerHandler: ((e: PointerEvent) => void) | null = null;
  // Track pending timers so unmount can cancel them cleanly. Without this,
  // AI moves and trick resolution can fire after the game's been swapped
  // out, leading to stale-state writes.
  const timers = new Set<ReturnType<typeof setTimeout>>();
  function later(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
    return t;
  }
  function clearTimers(): void {
    for (const t of timers) clearTimeout(t);
    timers.clear();
  }

  function passDirFor(n: number): PassDir {
    return PASS_CYCLE[n % 4] as PassDir;
  }

  function build(): void {
    boardEl.replaceChildren();
    piles = {};
    // hands
    piles.S = makePile({ id: "S", type: "hand", x: 70, y: 380, fanX: 22, fan: 0 });
    piles.N = makePile({ id: "N", type: "hand", x: 70, y: 10, fanX: 22, fan: 0 });
    piles.W = makePile({ id: "W", type: "hand", x: 10, y: 100, fanX: 0, fan: 14 });
    piles.E = makePile({ id: "E", type: "hand", x: 650, y: 100, fanX: 0, fan: 14 });
    // trick spots
    piles.tS = makePile({ id: "tS", type: "trick", x: 330, y: 270 });
    piles.tN = makePile({ id: "tN", type: "trick", x: 330, y: 170 });
    piles.tW = makePile({ id: "tW", type: "trick", x: 270, y: 220 });
    piles.tE = makePile({ id: "tE", type: "trick", x: 390, y: 220 });
    for (const p of Object.values(piles)) boardEl.appendChild(p.el);

    statusEl = document.createElement("div");
    statusEl.className = "hearts-status";
    boardEl.appendChild(statusEl);

    passBtnEl = document.createElement("button");
    passBtnEl.className = "hearts-pass-btn";
    passBtnEl.textContent = "Pass";
    passBtnEl.addEventListener("click", onPassClick);
    boardEl.appendChild(passBtnEl);

    scoreEl = document.createElement("div");
    scoreEl.className = "hearts-score";
    boardEl.appendChild(scoreEl);

    // single pointerdown listener for human plays
    pointerHandler = (e: PointerEvent) => {
      const cardEl = findCardEl(e.target);
      if (!cardEl) return;
      const cardId = cardEl.dataset.id;
      if (!cardId) return;
      onHumanClick(cardId, e);
    };
    boardEl.addEventListener("pointerdown", pointerHandler);
  }

  function findCardEl(target: EventTarget | null): HTMLElement | null {
    let el = target as HTMLElement | null;
    while (el && el !== boardEl) {
      if (el.classList && el.classList.contains("card")) return el;
      el = el.parentElement;
    }
    return null;
  }

  function cardEl(cardId: string): HTMLElement | null {
    return boardEl.querySelector(`.card[data-id="${cardId}"]`) as HTMLElement | null;
  }

  function newHand(): void {
    // reset hand-scoped state
    for (const seat of SEATS) {
      players[seat].hand = [];
      players[seat].takenThisHand = [];
    }
    trick = [];
    heartsBroken = false;
    selected.clear();
    passDir = passDirFor(handNum);

    // remove existing card DOM
    for (const el of boardEl.querySelectorAll(".card")) el.remove();
    for (const p of Object.values(piles)) p.cards = [];

    // shuffle and deal
    const deck = shuffle(makeDeck(0));
    for (let i = 0; i < 13; i++) {
      for (const seat of SEATS) {
        const card = deck.pop();
        if (!card) continue;
        card.faceUp = seat === "S";
        players[seat].hand.push(card);
        pushCard(piles[seat], card, boardEl);
      }
    }
    // sort hands by suit then rank for display
    for (const seat of SEATS) {
      sortHand(players[seat].hand);
      piles[seat].cards = players[seat].hand.slice();
    }
    relayoutAll(piles);

    if (passDir === "keep") {
      phase = "play";
      leadSeat = findHolder("2♣");
      updateStatus();
      maybeAiTurn();
    } else {
      phase = "pass-select";
      updateStatus();
    }
    renderScore();
    ctx.history.clear();
    ctx.markDirty?.();
  }

  function sortHand(hand: Card[]): void {
    const order: Record<Suit, number> = { "♣": 0, "♦": 1, "♥": 2, "♠": 3 };
    hand.sort((a, b) => order[a.suit] - order[b.suit] || a.rank - b.rank);
  }

  function findHolder(cardLabel: string): Seat {
    // cardLabel like '2♣'
    const rank = cardLabel === "A♠" ? 1 : cardLabel === "Q♠" ? 12 : 2;
    const suit = cardLabel.slice(-1) as Suit;
    for (const seat of SEATS) {
      for (const c of players[seat].hand) {
        if (c.suit === suit && c.rank === rank) return seat;
      }
    }
    return "S";
  }

  function updateStatus(): void {
    if (!statusEl || !passBtnEl) return;
    let txt = "";
    if (phase === "pass-select") {
      const target = PASS_TO[passDir as PassDirActive]["S"];
      txt = `Pass 3 to ${target} (${selected.size}/3)`;
      passBtnEl.style.display = "";
      passBtnEl.disabled = selected.size !== 3;
    } else if (phase === "play") {
      passBtnEl.style.display = "none";
      if (leadSeat === "S") txt = trick.length === 0 ? "Your lead" : "Your turn";
      else txt = `${leadSeat} is thinking…`;
    } else if (phase === "over") {
      passBtnEl.style.display = "none";
      txt = "";
    }
    statusEl.textContent = txt;
  }

  function renderScore(): void {
    if (!scoreEl) return;
    const taken = (seat: Seat): number => {
      let h = 0,
        q = 0;
      for (const c of players[seat].takenThisHand) {
        if (c.suit === "♥") h++;
        if (c.suit === "♠" && c.rank === 12) q = 13;
      }
      return h + q;
    };
    scoreEl.replaceChildren();
    for (const seat of SEATS) {
      const row = document.createElement("div");
      row.className = "hearts-score-row";
      row.textContent = `${seat} ${players[seat].score} (+${taken(seat)})`;
      scoreEl.appendChild(row);
    }
  }

  function onPassClick(): void {
    if (phase !== "pass-select" || selected.size !== 3) return;
    // Capture human's passes
    const outgoing: Record<Seat, Card[]> = { S: [], W: [], N: [], E: [] };
    outgoing.S = [...selected]
      .map((cardId) => players.S.hand.find((c) => c.id === cardId))
      .filter((c): c is Card => Boolean(c));
    // AI picks 3 cards each
    for (const seat of ["W", "N", "E"] as Seat[]) {
      outgoing[seat] = aiPickPass(seat, passDir);
    }
    // Apply passes simultaneously
    const activeDir = passDir as PassDirActive;
    for (const seat of SEATS) {
      const target = PASS_TO[activeDir][seat];
      const passed = outgoing[seat];
      players[seat].hand = players[seat].hand.filter((c) => !passed.includes(c));
      players[target].hand.push(...passed);
    }
    selected.clear();
    // Sort and re-pile each hand
    for (const seat of SEATS) {
      sortHand(players[seat].hand);
      // Sync: south is face-up, others face-down
      for (const c of players[seat].hand) c.faceUp = seat === "S";
      piles[seat].cards = players[seat].hand.slice();
    }
    // Sync DOM: a card might have moved to a different hand's pile.
    // Update faceUp first (so the new owner's render matches), then
    // animate each card to its new slot.
    for (const seat of SEATS) {
      for (const c of players[seat].hand) {
        const el = cardEl(c.id);
        if (!el) continue;
        el.dataset.pile = seat;
        setFaceUp(el, c, c.faceUp);
        el.classList.remove("hearts-selected");
      }
    }
    // animate-then-relayout: animateToSlot reads each card's existing
    // left/top as the start, so we call it before relayoutAll would
    // teleport the cards.
    const animMoves: Promise<void>[] = [];
    for (const seat of SEATS) {
      const p = piles[seat];
      for (let i = 0; i < p.cards.length; i++) {
        animMoves.push(animateToSlot(p, i));
      }
    }
    void Promise.all(animMoves);
    phase = "play";
    leadSeat = findHolder("2♣");
    sfx("flip");
    updateStatus();
    maybeAiTurn();
  }

  function onHumanClick(cardId: string, _e: PointerEvent): void {
    if (phase === "pass-select") {
      const card = players.S.hand.find((c) => c.id === cardId);
      if (!card) return;
      if (selected.has(cardId)) {
        selected.delete(cardId);
        cardEl(cardId)?.classList.remove("hearts-selected");
      } else {
        if (selected.size >= 3) return;
        selected.add(cardId);
        cardEl(cardId)?.classList.add("hearts-selected");
      }
      updateStatus();
      return;
    }
    if (phase === "play" && leadSeat === "S") {
      const card = players.S.hand.find((c) => c.id === cardId);
      if (!card) return;
      if (!isLegalPlay("S", card)) {
        sfx("invalid");
        return;
      }
      playCard("S", card);
    }
  }

  function isLegalPlay(seat: Seat, card: Card): boolean {
    const hand = players[seat].hand;
    // First trick of the hand: 2♣ must be led, no points may be discarded.
    const firstTrick = isFirstTrickOfHand();
    if (firstTrick && trick.length === 0) {
      if (!(card.suit === "♣" && card.rank === 2)) return false;
    }
    if (trick.length === 0) {
      // leading
      if (card.suit === "♥" && !heartsBroken) {
        // Only if hand is all hearts
        if (hand.some((c) => c.suit !== "♥")) return false;
      }
      return true;
    }
    const ledSuit = trick[0].card.suit;
    const hasLed = hand.some((c) => c.suit === ledSuit);
    if (hasLed && card.suit !== ledSuit) return false;
    if (firstTrick && !hasLed) {
      // Can't dump points on first trick unless forced
      const onlyPoints = hand.every((c) => c.suit === "♥" || (c.suit === "♠" && c.rank === 12));
      if (!onlyPoints) {
        if (card.suit === "♥") return false;
        if (card.suit === "♠" && card.rank === 12) return false;
      }
    }
    return true;
  }

  function isFirstTrickOfHand(): boolean {
    if (trick.length === 0) {
      // Are we *about* to start the first trick (no one has played at all)?
      let cardsInHands = 0;
      for (const seat of SEATS) cardsInHands += players[seat].hand.length;
      return cardsInHands === 52;
    }
    // mid-trick: count remaining cards
    let cardsInHands = 0;
    for (const seat of SEATS) cardsInHands += players[seat].hand.length;
    return cardsInHands >= 52 - trick.length;
  }

  function playCard(seat: Seat, card: Card): void {
    // Remove from hand
    players[seat].hand = players[seat].hand.filter((c) => c !== card);
    piles[seat].cards = players[seat].hand.slice();
    // Face up before placing
    card.faceUp = true;
    const el = cardEl(card.id);
    if (el) setFaceUp(el, card, true);
    // Mark hearts broken
    if (card.suit === "♥") heartsBroken = true;
    trick.push({ seat, card });
    // Move card to trick spot
    const trickPile = piles["t" + seat];
    trickPile.cards.push(card);
    if (el) {
      el.style.zIndex = "900";
      const dest = { x: trickPile.x, y: trickPile.y };
      void moveTo(el, dest.x, dest.y).then(() => {
        el.style.zIndex = "900";
      });
    }
    relayout(piles[seat]);
    sfx("place");

    if (trick.length === 4) {
      later(resolveTrick, 600);
      return;
    }
    leadSeat = nextSeat(seat);
    updateStatus();
    maybeAiTurn();
  }

  function nextSeat(seat: Seat): Seat {
    const i = SEATS.indexOf(seat);
    return SEATS[(i + 1) % 4];
  }

  function resolveTrick(): void {
    const ledSuit = trick[0].card.suit;
    let winner = trick[0];
    for (const entry of trick) {
      if (entry.card.suit === ledSuit && entry.card.rank > winner.card.rank) {
        winner = entry;
      }
    }
    const points =
      trick.filter((t) => t.card.suit === "♥").length +
      trick.filter((t) => t.card.suit === "♠" && t.card.rank === 12).length * 13;
    // Award captured cards to winner
    for (const entry of trick) {
      players[winner.seat].takenThisHand.push(entry.card);
      const el = cardEl(entry.card.id);
      if (el) el.remove();
      piles["t" + entry.seat].cards = [];
    }
    if (points > 0) sfx("flip");
    trick = [];
    renderScore();
    // Hand over?
    let cardsInHands = 0;
    for (const seat of SEATS) cardsInHands += players[seat].hand.length;
    if (cardsInHands === 0) {
      scoreHand();
      return;
    }
    leadSeat = winner.seat;
    updateStatus();
    maybeAiTurn();
  }

  let matchOverEl: HTMLDivElement | null = null;
  function showMatchOver(ranked: Seat[]): void {
    if (matchOverEl) matchOverEl.remove();
    matchOverEl = document.createElement("div");
    matchOverEl.className = "hearts-match-over";
    const card = document.createElement("div");
    card.className = "hearts-match-card";
    const title = document.createElement("h2");
    title.textContent = `${ranked[0]} wins`;
    card.appendChild(title);
    for (let i = 0; i < ranked.length; i++) {
      const seat = ranked[i];
      const row = document.createElement("div");
      row.className = "hearts-match-row" + (i === 0 ? " winner" : "");
      const place = document.createElement("span");
      place.textContent = String(i + 1) + ".";
      const who = document.createElement("span");
      who.textContent = seat;
      const score = document.createElement("span");
      score.textContent = String(players[seat].score);
      row.appendChild(place);
      row.appendChild(who);
      row.appendChild(score);
      card.appendChild(row);
    }
    const btn = document.createElement("button");
    btn.className = "hearts-match-btn";
    btn.textContent = "New Match";
    btn.addEventListener("click", () => {
      matchOverEl?.remove();
      matchOverEl = null;
      newGame();
    });
    card.appendChild(btn);
    matchOverEl.appendChild(card);
    boardEl.appendChild(matchOverEl);
  }

  function scoreHand(): void {
    const got: Record<Seat, number> = { S: 0, W: 0, N: 0, E: 0 };
    for (const seat of SEATS) {
      let p = 0;
      for (const c of players[seat].takenThisHand) {
        if (c.suit === "♥") p++;
        if (c.suit === "♠" && c.rank === 12) p += 13;
      }
      got[seat] = p;
    }
    // Shoot the moon?
    const shooter = SEATS.find((s) => got[s] === 26);
    if (shooter) {
      for (const s of SEATS) players[s].score += s === shooter ? 0 : 26;
    } else {
      for (const s of SEATS) players[s].score += got[s];
    }
    renderScore();
    // Match over?
    if (SEATS.some((s) => players[s].score >= 100)) {
      phase = "over";
      const ranked = SEATS.slice().sort((a, b) => players[a].score - players[b].score);
      const winnerSeat = ranked[0];
      if (winnerSeat === "S") {
        sfx("win");
        ctx.onWin?.();
      } else {
        ctx.onLose?.();
      }
      showMatchOver(ranked);
      updateStatus();
      return;
    }
    // Next hand
    handNum++;
    later(newHand, 1200);
  }

  function maybeAiTurn(): void {
    if (phase !== "play") return;
    if (leadSeat === "S") return;
    later(() => {
      if (phase !== "play" || leadSeat === "S") return;
      const card = aiPick(leadSeat);
      if (card) playCard(leadSeat, card);
    }, 450);
  }

  // ── AI ─────────────────────────────────────────────────────────────

  function aiPickPass(seat: Seat, _dir: PassDir): Card[] {
    const hand = players[seat].hand.slice();
    const chosen: Card[] = [];
    // Q♠ is liability if you have <4 spades or no low spades to push it
    const spades = hand.filter((c) => c.suit === "♠");
    const hasQS = spades.find((c) => c.rank === 12);
    if (hasQS && spades.filter((c) => c.rank < 12).length < 3) {
      chosen.push(hasQS);
    }
    // A♠/K♠ are dangerous unless you have ≥4 low spades to dodge Q♠
    const aks = spades.filter((c) => c.rank === 13 || c.rank === 14 || c.rank === 1);
    for (const c of aks) {
      if (chosen.length >= 3) break;
      if (spades.length - chosen.length < 4) chosen.push(c);
    }
    // Fill with high non-spade cards from short suits (to enable voiding)
    const rest = hand.filter((c) => !chosen.includes(c));
    const bySuit: Record<Suit, Card[]> = { "♣": [], "♦": [], "♥": [], "♠": [] };
    for (const c of rest) bySuit[c.suit].push(c);
    for (const s of Object.values(bySuit)) s.sort((a, b) => b.rank - a.rank);
    // Prefer high hearts (A♥, K♥, Q♥)
    const hh = bySuit["♥"].slice(0, 3);
    for (const c of hh) {
      if (chosen.length >= 3) break;
      chosen.push(c);
    }
    // Then high cards from short clubs/diamonds (so AI can void)
    const others = [...bySuit["♣"], ...bySuit["♦"]].sort((a, b) => b.rank - a.rank);
    for (const c of others) {
      if (chosen.length >= 3) break;
      chosen.push(c);
    }
    // Fallback: highest of anything
    if (chosen.length < 3) {
      const remaining = hand.filter((c) => !chosen.includes(c)).sort((a, b) => b.rank - a.rank);
      while (chosen.length < 3 && remaining.length) {
        const next = remaining.shift();
        if (next) chosen.push(next);
      }
    }
    return chosen.slice(0, 3);
  }

  function aiPick(seat: Seat): Card | null {
    const hand = players[seat].hand;
    if (hand.length === 0) return null;
    const firstTrick = isFirstTrickOfHand();

    if (trick.length === 0) {
      // Leading
      if (firstTrick) {
        return hand.find((c) => c.suit === "♣" && c.rank === 2) || hand[0];
      }
      // Find shoot-the-moon attempt: if AI has taken all penalties so far
      // and the hand isn't yet half over, try to take everything.
      const taken = players[seat].takenThisHand;
      const tookAllSoFar =
        taken.length > 0 &&
        SEATS.every(
          (s) =>
            s === seat ||
            players[s].takenThisHand.every(
              (c) => c.suit !== "♥" && !(c.suit === "♠" && c.rank === 12),
            ),
        );
      if (tookAllSoFar && taken.filter((c) => c.suit === "♥").length >= 4) {
        // Lead high to keep winning
        const playable = hand.filter((c) => c.suit !== "♥" || heartsBroken);
        playable.sort((a, b) => b.rank - a.rank);
        if (playable[0]) return playable[0];
      }
      // Normal: lead lowest from longest non-heart suit
      const bySuit = groupBy(hand);
      const order: Suit[] = ["♣", "♦", "♠", "♥"];
      let pick: Card | null = null;
      for (const s of order) {
        const list = bySuit[s];
        if (!list || list.length === 0) continue;
        if (s === "♥" && !heartsBroken && hand.some((c) => c.suit !== "♥")) continue;
        // Skip leading Q♠ unless forced
        const candidates = list.filter((c) => !(c.suit === "♠" && c.rank === 12));
        const arr = candidates.length ? candidates : list;
        arr.sort((a, b) => a.rank - b.rank);
        if (!pick || arr[0].rank < pick.rank) {
          if (!pick) pick = arr[0];
          else if (list.length > bySuit[pick.suit].length) pick = arr[0];
        }
      }
      return pick || hand[0];
    }

    // Following
    const ledSuit = trick[0].card.suit;
    const inSuit = hand.filter((c) => c.suit === ledSuit);
    const currentWinner = trick.reduce(
      (a, b) =>
        a.card.suit === ledSuit && b.card.suit === ledSuit && b.card.rank > a.card.rank
          ? b
          : a.card.suit === ledSuit
            ? a
            : b,
      trick[0],
    );
    const trickHasPoints = trick.some(
      (t) => t.card.suit === "♥" || (t.card.suit === "♠" && t.card.rank === 12),
    );

    if (inSuit.length > 0) {
      // Try to go under the current winner
      inSuit.sort((a, b) => a.rank - b.rank);
      const winningCard = currentWinner.card;
      const safe = inSuit.filter((c) => c.rank < winningCard.rank);
      if (firstTrick) {
        // Just go low; no point dumping
        return safe.length ? safe[safe.length - 1] : inSuit[inSuit.length - 1];
      }
      if (safe.length > 0) return safe[safe.length - 1]; // highest safe
      // Forced to win the trick (or could win). If trick has points, dump lowest in-suit.
      if (trickHasPoints) return inSuit[0];
      // No points yet — winning is fine. Play highest.
      return inSuit[inSuit.length - 1];
    }
    // Off-suit: dump
    // Q♠ first
    const qs = hand.find((c) => c.suit === "♠" && c.rank === 12);
    if (qs && !firstTrick) return qs;
    // High hearts
    const hearts = hand.filter((c) => c.suit === "♥").sort((a, b) => b.rank - a.rank);
    if (hearts.length > 0 && !firstTrick) return hearts[0];
    // High non-points
    const others = hand.filter((c) => c.suit !== "♥").sort((a, b) => b.rank - a.rank);
    if (others.length > 0) return others[0];
    // Anything
    return hand[hand.length - 1];
  }

  function groupBy(cards: Card[]): Record<Suit, Card[]> {
    const out: Record<Suit, Card[]> = { "♣": [], "♦": [], "♥": [], "♠": [] };
    for (const c of cards) out[c.suit].push(c);
    return out;
  }

  // ── Lifecycle ──────────────────────────────────────────────────────

  function newGame(): void {
    for (const seat of SEATS) {
      players[seat].score = 0;
      players[seat].takenThisHand = [];
      players[seat].hand = [];
    }
    handNum = 0;
    phase = "idle";
    trick = [];
    heartsBroken = false;
    selected.clear();
    newHand();
  }

  function undo(): boolean {
    // Hearts undo is tricky (AI choices are non-deterministic). Skipping
    // mid-hand undo; ctrl+Z is a no-op once a play is committed.
    return false;
  }

  build();
  if (ctx.restore && ctx.restore.scores) {
    // Restore cumulative scores only — start a fresh hand at that score.
    const scores = ctx.restore.scores;
    for (const seat of SEATS) {
      players[seat].score = scores[seat] || 0;
    }
    handNum = ctx.restore.handNum || 0;
  }
  newHand();

  return {
    id,
    label,
    unmount() {
      clearTimers();
      if (matchOverEl) {
        matchOverEl.remove();
        matchOverEl = null;
      }
      if (pointerHandler) boardEl.removeEventListener("pointerdown", pointerHandler);
      boardEl.replaceChildren();
    },
    newGame,
    undo,
    serialize() {
      const scores: Partial<Record<Seat, number>> = {};
      for (const s of SEATS) scores[s] = players[s].score;
      return { scores, handNum };
    },
    canUndo() {
      return false;
    },
    minSize: { w: MIN_W, h: MIN_H },
  };
}
