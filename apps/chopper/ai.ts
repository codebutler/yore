// Single-player enemy commander. Ticks each frame, decides what to
// spawn from a difficulty-weighted bag on a cadence, and drives the
// enemy helicopter via a tiny patrol/engage/retreat state machine.
//
// Acts as the *enemy* CPU player in single-player matches:
//   - Spawn loop:    queues ground orders on SPAWN_INTERVAL cadence.
//   - Counter-air:   if the player heli loiters in enemy airspace,
//                    force a missile-launcher to push back.
//   - Engineer:      if the player owns any bunker, prioritize an
//                    engineer to recapture.
//   - Heli:          patrol near base; engage the player when they
//                    enter enemy half; retreat to refuel when low HP.
//
// Net-Battle difficulty disables auto-spawn entirely (SPAWN_INTERVAL=0)
// so both human players drive everything via orders. Task 27 will swap
// the AI out altogether for net play.

import { UNITS } from "./units.ts";

const SPAWN_INTERVAL: Record<string, number> = {
  tutorial: 6000,
  "armor-alley": 4000,
  "net-battle": 0,
};
const BAG: Record<string, string[]> = {
  tutorial: ["infantry", "infantry", "tank"],
  "armor-alley": [
    "infantry",
    "infantry",
    "infantry",
    "engineer",
    "engineer",
    "tank",
    "tank",
    "missile-launcher",
    "missile-van",
  ],
};

type ChopperUnit = {
  side: string;
  x: number;
  y: number;
  hp: number;
  alive?: boolean;
  _mode?: string;
  _counterAirTimer?: number;
};
type ChopperBunker = { owner: string };
type ChopperBase = { side: string; x: number };
type ChopperGame = {
  state: {
    over: boolean;
    helicopters: ChopperUnit[];
    bunkers: ChopperBunker[];
    bases: ChopperBase[];
    funds: Record<string, number>;
    tMs: number;
  };
  queueOrder: (side: string, kind: string) => void;
  input: (
    side: string,
    opts: { aimX: number; aimY: number; firing: boolean; bombing: boolean },
  ) => void;
};

export function createAI(game: ChopperGame, difficulty: string) {
  let spawnCd = SPAWN_INTERVAL[difficulty] ?? 4000;
  // Cache the enemy heli ref once. integrateHelicopterRebuild mutates
  // the existing slot in place on respawn, so this reference stays
  // valid across deaths.
  const heli = game.state.helicopters.find((h: { side: string }) => h.side === "enemy");

  function tick(dtMs: number) {
    if (game.state.over) return;
    tickSpawn(dtMs);
    tickHeli(dtMs);
  }

  function tickSpawn(dtMs: number) {
    // Net-Battle: no auto-spawn (humans drive everything). Bail before
    // touching the cooldown so a 0-interval doesn't busy-loop.
    if (SPAWN_INTERVAL[difficulty] === 0) return;
    spawnCd -= dtMs;
    if (spawnCd > 0) return;
    spawnCd = SPAWN_INTERVAL[difficulty];
    let kind = pickFromBag(difficulty);
    // Counter-air: if the player chopper is deep in enemy half, build
    // up a timer on the enemy heli; once it exceeds 12s, half the time
    // force a missile-launcher to push back. Reset whenever the player
    // retreats or after we react.
    const player = game.state.helicopters.find((h: { side: string }) => h.side === "player");
    if (heli && player && player.x > 3000) {
      heli._counterAirTimer = (heli._counterAirTimer || 0) + dtMs;
      if (heli._counterAirTimer > 12_000 && Math.random() < 0.5) {
        kind = "missile-launcher";
        heli._counterAirTimer = 0;
      }
    } else if (heli) {
      heli._counterAirTimer = 0;
    }
    // Engineer dispatch: any bunker player-owned? Re-capture priority
    // overrides the bag pick. Cost-check first so we don't waste the
    // tick on an order that queueOrder would silently reject.
    const playerBunkers = game.state.bunkers.filter((b: { owner: string }) => b.owner === "player");
    if (playerBunkers.length && game.state.funds.enemy >= UNITS.engineer.cost) {
      kind = "engineer";
    }
    if (game.state.funds.enemy >= UNITS[kind as keyof typeof UNITS].cost) {
      game.queueOrder("enemy", kind);
    }
  }

  function tickHeli(_dtMs: number) {
    if (!heli || !heli.alive) return;
    const player = game.state.helicopters.find((h: { side: string }) => h.side === "player");
    const base = game.state.bases.find((b: { side: string }) => b.side === "enemy");
    if (!base) return;

    // State machine: 'patrol' | 'engage' | 'retreat'.
    // Stored on the heli object as _mode so it survives across ticks
    // (and is visible in DevTools when debugging).
    if (heli.hp < 8) heli._mode = "retreat";
    else if (player && player.x > 3000) heli._mode = "engage";
    else heli._mode = "patrol";

    let aimX, aimY;
    if (heli._mode === "retreat") {
      // Hover near the landing pad. y=200 is just above the pad
      // (pad-top is GROUND_LINE - 60 - 4 = 196), close enough that
      // integrateFuel's landed check + refuel loop kicks in.
      aimX = base.x;
      aimY = 200;
    } else if (heli._mode === "engage" && player) {
      // Aim slightly above the player so bullets/bombs lead a hovering
      // target rather than passing under it.
      aimX = player.x;
      aimY = player.y - 8;
    } else {
      // Patrol: gentle sine sweep above the enemy base.
      aimX = base.x + Math.sin(game.state.tMs / 1200) * 200;
      aimY = 180;
    }

    // Only fire when actually engaging and within gun range; fuel/ammo
    // limits are enforced by maybeFireGun + integrateFuel naturally.
    const firing =
      heli._mode === "engage" && !!player && Math.hypot(player.x - heli.x, player.y - heli.y) < 500;

    game.input("enemy", { aimX, aimY, firing, bombing: false });
  }

  return { tick };
}

function pickFromBag(difficulty: string | number) {
  const bag = BAG[difficulty] || BAG["armor-alley"];
  return bag[Math.floor(Math.random() * bag.length)];
}
