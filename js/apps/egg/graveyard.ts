// Past-pet history. Persisted under yore-tama-graveyard as an array of
// small records, capped at MAX_PETS so the localStorage entry stays
// bounded. The LCD's graveyard screen is a tiny ASCII-ish list rendered
// directly to the canvas via the drawing helpers passed in from render.js.

import { storage } from "../../app-state.ts";
import type { EggState } from "./state.ts";

const STORAGE_KEY = "yore-tama-graveyard";
const MAX_PETS = 50;

export interface PetRecord {
  diedAt: number;
  bornAt: number;
  stage: keyof typeof STAGE_LETTER;
  [key: string]: unknown;
}

export function listPets(): PetRecord[] {
  return storage.getJson(STORAGE_KEY) ?? [];
}

export function pushPet(record: PetRecord) {
  const list = listPets();
  list.unshift(record);
  if (list.length > MAX_PETS) list.length = MAX_PETS;
  storage.setJson(STORAGE_KEY, list);
}

// Renders into the LCD's play area. Tools passed by render.js: blit() for
// sprites and drawNumber() for tiny digits. Keeps render.js as the single
// owner of glyph data — we just orchestrate layout here.
export function drawGraveyardScreen(
  ctx: OffscreenCanvasRenderingContext2D,
  _state: EggState | null,
  {
    blit,
    drawNumber,
  }: {
    blit: (
      ctx: OffscreenCanvasRenderingContext2D,
      sprite: number[][] | null,
      x: number,
      y: number,
      invert?: boolean,
    ) => void;
    drawNumber: (ctx: OffscreenCanvasRenderingContext2D, n: number, x: number, y: number) => void;
  },
) {
  const list = listPets();
  // Header: tiny tombstone glyph + count.
  blit(ctx, MINI_TOMB, 1, 9);
  drawNumber(ctx, list.length, 8, 10);
  // Up to 3 records, each one row: tombstone + days lived.
  for (let i = 0; i < Math.min(3, list.length); i++) {
    const y = 17 + i * 5;
    const pet = list[i];
    const days = Math.floor((pet.diedAt - pet.bornAt) / 86400000);
    blit(ctx, MINI_TOMB, 1, y);
    drawNumber(ctx, days, 8, y + 1);
    // Stage glyph — single letter for the stage reached.
    blit(ctx, STAGE_LETTER[pet.stage] || STAGE_LETTER.adult, 22, y + 1);
  }
  // Footer hint when empty.
  if (list.length === 0) {
    blit(ctx, MINI_TOMB, 20, 17);
    blit(ctx, MINI_HEART, 26, 17);
  }
}

// Tiny glyphs (5×5 / 3×5). Each is a 2D 0/1 array compatible with the
// `blit` helper from render.js.
function px(rows: string[]) {
  return rows.map((row: string) => row.split("").map((c: string) => (c === "#" ? 1 : 0)));
}

const MINI_TOMB = px([".###.", "#####", "#.#.#", "#####", "#####"]);

const MINI_HEART = px([".#.#.", "#####", "#####", ".###.", "..#.."]);

const STAGE_LETTER = {
  baby: px(["###", "#..", "###", "#..", "###"]), // B
  child: px(["###", "#..", "#..", "#..", "###"]), // C
  teen: px(["###", ".#.", ".#.", ".#.", ".#."]), // T
  adult: px([".#.", "###", "#.#", "#.#", "#.#"]), // A
  senior: px(["###", "#..", "###", "..#", "###"]), // S
};
