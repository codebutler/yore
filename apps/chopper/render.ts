// Chopper's pictures. The battlefield is drawn by its painter worker
// (battlefield-worker.ts) from a per-frame snapshot of the game
// (`chopperFrame`, plain JSON); the radar strip is a handful of rectangles,
// so it is a VectorCanvas scene (`renderRadar`). Both use the theme's
// foreground for your side and its accent for the enemy.
import type { VectorCanvasNode, VectorCanvasState } from "../../sdk/gui/toolkit.ts";
import { Color } from "../../sdk/std/color.ts";
import { WORLD_W } from "./game.ts";

type Bullet = { x: number; y: number; side: string };
type Bomb = { x: number; y: number };
type Missile = { x: number; y: number; angle: number; side: string };
type Explosion = { x: number; y: number; r: number; t: number };
type Heli = { x: number; y: number; facing: number; hp: number; side: string; alive: boolean };
type ParachuteUnit = { x: number; y: number; side: string };
type Bunker = { x: number; hp: number; side: string; owner: string; super?: boolean };
type Base = { x: number; hp: number; side: string };
type Turret = { x: number; hp: number; alive: boolean; _target?: { x: number; y: number } | null };
type Unit = { x: number; kind: string; side: string };

/** What the battlefield worker draws from: the parts of the game state it
 *  shows, the camera, whose side the viewer is on, and the canvas size. */
export type ChopperFrame = {
  readonly camera: { x: number; w: number; h: number };
  readonly viewSide: string;
  readonly width: number;
  readonly height: number;
  readonly tMs: number;
  readonly difficulty: string;
  readonly bunkers: Bunker[];
  readonly bases: Base[];
  readonly turrets: { x: number; hp: number; alive: boolean; target: [number, number] | null }[];
  readonly units: Unit[];
  readonly helicopters: Heli[];
  readonly parachutes: ParachuteUnit[];
  readonly bullets: Bullet[];
  readonly bombs: Bomb[];
  readonly missiles: Missile[];
  readonly explosions: Explosion[];
};

type State = {
  tMs: number;
  difficulty: string;
  bunkers: Bunker[];
  bases: Base[];
  turrets: Turret[];
  units: Unit[];
  helicopters: Heli[];
  parachutes: ParachuteUnit[];
  bullets: Bullet[];
  bombs: Bomb[];
  missiles: Missile[];
  explosions: Explosion[];
};

const pick = <T extends object, K extends keyof T>(list: T[], keys: K[]): Pick<T, K>[] =>
  list.map((item) => {
    const out = {} as Pick<T, K>;
    for (const k of keys) if (item[k] !== undefined) out[k] = item[k];
    return out;
  });

/** The battlefield as the worker draws it, `width`×`height` pixels. */
export function chopperFrame(
  game: { state: State },
  camera: { x: number; w: number; h: number },
  viewSide = "player",
  width = camera.w,
  height = camera.h,
): ChopperFrame {
  const t = game.state;
  return {
    camera: { x: camera.x, w: camera.w, h: camera.h },
    viewSide,
    width,
    height,
    tMs: t.tMs,
    difficulty: t.difficulty,
    bunkers: pick(t.bunkers, ["x", "hp", "side", "owner", "super"]),
    bases: pick(t.bases, ["x", "hp", "side"]),
    turrets: t.turrets.map((q) => ({
      x: q.x,
      hp: q.hp,
      alive: q.alive,
      target: q._target ? [q._target.x, q._target.y] : null,
    })),
    units: pick(t.units, ["x", "kind", "side"]),
    helicopters: pick(t.helicopters, ["x", "y", "facing", "hp", "side", "alive"]),
    parachutes: pick(t.parachutes, ["x", "y", "side"]),
    bullets: pick(t.bullets, ["x", "y", "side"]),
    bombs: pick(t.bombs, ["x", "y"]),
    missiles: pick(t.missiles, ["x", "y", "angle", "side"]),
    explosions: pick(t.explosions, ["x", "y", "r", "t"]),
  };
}

const mine = (side: string, view: string) =>
  view === "enemy" ? side === "enemy" : side === "player";

/** The radar strip: the whole world squeezed into `width`×`height`, with the
 *  camera's span outlined. */
export function renderRadar(
  game: { state: Pick<State, "bunkers" | "bases" | "units" | "helicopters"> },
  camera: { x: number; w: number },
  viewSide = "player",
  width = 320,
  height = 40,
): VectorCanvasState {
  const fg = Color.foreground;
  const accent = Color.accent;
  const nodes: VectorCanvasNode[] = [];
  const rect = (x: number, y: number, w: number, h: number, color: Color) =>
    nodes.push({ kind: "rectangle", x, y, width: w, height: h, paint: { type: "solid", color } });
  const side = (s: string) => (mine(s, viewSide) ? fg : accent);
  rect(0, height - 4, width, 4, fg.withOpacity(0.18));
  for (const b of game.state.bunkers) {
    const x = (b.x / WORLD_W) * width;
    const w = b.super ? 4 : 2;
    rect(
      x - w / 2,
      height - 12,
      w,
      8,
      b.owner === "neutral" ? fg.withOpacity(0.55) : side(b.owner),
    );
  }
  for (const b of game.state.bases)
    rect((b.x / WORLD_W) * width - 4, height - 14, 8, 12, side(b.side));
  for (const u of game.state.units)
    rect((u.x / WORLD_W) * width - 1, height - 8, 2, 2, side(u.side));
  for (const h of game.state.helicopters)
    if (h.alive) rect((h.x / WORLD_W) * width - 2, 2, 4, 4, side(h.side));
  const x0 = (camera.x / WORLD_W) * width;
  const x1 = ((camera.x + camera.w) / WORLD_W) * width;
  nodes.push({
    kind: "rectangle",
    x: x0,
    y: 1,
    width: x1 - x0,
    height: height - 3,
    paint: { type: "none" },
    stroke: { color: fg.withOpacity(0.55), width: 1 },
  });
  return { width, height, appearance: "plain", content: nodes, overlay: [] };
}
