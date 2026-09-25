// games/types.ts — the GameModule contract the four Solitaire variants
// implement, plus the shared card vocabulary re-exported from the CardTable
// widget (sdk/gui/card-table.ts). DOM-free (#627 Phase 4, issue #864): games
// are pure rule modules mounted onto a CardTable — piles/predicates/deal
// scripts in, typed value events out. The old typed seam over the card-engine
// DOM half is gone with that half (card-el/pile/dnd/anim were absorbed into
// the widget); the pure engine modules (deck/history/persist/sfx) are imported
// by each game directly.

import type { CardTable } from "../../../../sdk/gui/card-table.ts";

export type {
  CardId,
  CardMove,
  CardSpec,
  CardTap,
  PileId,
  PileSpec,
  PileType,
  Suit,
} from "../../../../sdk/gui/card-table.ts";
export type { CardTable };

// The serialized card shape inside saved games — identical to CardSpec, named
// for its role in snapshots (`Record<PileId, CardSnap[]>`, the format every
// saved game has always used and must keep loading).
export type { CardSpec as CardSnap } from "../../../../sdk/gui/card-table.ts";

// ── The GameModule contract every variant implements ────────────────────

export interface GameHistory {
  commit(snapshot: unknown): void;
  undo(): unknown;
  canUndo(): boolean;
  clear(): void;
  size(): number;
}

export interface GameCtx {
  history: GameHistory;
  markDirty?(): void;
  onWin?(): void;
  onLose?(): void;
  restore: unknown;
}

export interface GameHandle {
  id?: string;
  label?: string;
  serialize(): unknown;
  unmount(): void;
  newGame(): void;
  canUndo?(): boolean;
  undo?(): boolean;
  getDifficulty?(): number;
  setDifficulty?(n: number): void;
  minSize?: { w: number; h: number };
}

export interface GameModule {
  MIN_W?: number;
  MIN_H?: number;
  mount(table: CardTable, ctx: GameCtx): GameHandle;
}
