// Mini-game: classic virtual-pet guessing game. Best of N rounds.
// Each round, the pet "turns" to face left or right. The player picks a
// direction with A (left) or C (right). Match the pet's facing to win.
// First to (ROUNDS/2)+1 wins; winning gives happy + lowers weight.
//
// The game state lives here as a tiny FSM; render.js reads it to draw the
// pet + arrows over the regular play area. menu.js routes button presses
// here while menu.screen === 'minigame'.

import { mutate, getState, EggState } from "./state.ts";
import { spriteFor } from "./sprites.ts";

const ROUNDS = 5;
const WIN_THRESHOLD = 3;

const game: {
  active: boolean;
  phase: "idle" | "guess" | "resolve" | "result";
  rounds: number;
  wins: number;
  losses: number;
  facing: "L" | "R" | null;
  spriteA: ReturnType<typeof spriteFor>["a"] | null;
  resolveAt: number;
  endAt: number;
} = {
  active: false,
  phase: "idle", // 'idle' | 'guess' | 'resolve' | 'result'
  rounds: 0,
  wins: 0,
  losses: 0,
  facing: null, // 'L' | 'R' (set when phase enters 'resolve')
  spriteA: null,
  resolveAt: 0, // timestamp when 'guess' flips to 'resolve'
  endAt: 0, // timestamp when 'result' flips back to idle
};

let soundsMod: Promise<typeof import("./sounds.ts")> | null = null;
function lazySounds() {
  if (!soundsMod) soundsMod = import("./sounds.ts");
  return soundsMod;
}

export function getMinigame() {
  return game;
}

export function startGame() {
  const s = getState();
  if (!s) return;
  Object.assign(game, {
    active: true,
    phase: "guess",
    rounds: ROUNDS,
    wins: 0,
    losses: 0,
    facing: null,
    spriteA: spriteFor(s, Date.now()).a,
    resolveAt: 0,
    endAt: 0,
  });
}

// Called by menu.handleButton when minigame is the active screen.
export function onButton(label: string) {
  if (!game.active) return;
  if (game.phase === "guess") {
    if (label !== "A" && label !== "C") return;
    const guess = label === "A" ? "L" : "R";
    game.facing = Math.random() < 0.5 ? "L" : "R";
    game.phase = "resolve";
    const correct = guess === game.facing;
    if (correct) game.wins += 1;
    else game.losses += 1;
    lazySounds().then((m: { gameWin: () => any; gameLose: () => any }) =>
      correct ? m.gameWin && m.gameWin() : m.gameLose && m.gameLose(),
    );
    // Linger on the reveal for a beat, then either start the next round
    // or finish.
    setTimeout(() => {
      const done =
        game.wins >= WIN_THRESHOLD ||
        game.losses >= WIN_THRESHOLD ||
        game.wins + game.losses >= game.rounds;
      if (done) finish();
      else {
        game.phase = "guess";
        game.facing = null;
      }
    }, 700);
    return;
  }
  if (game.phase === "result") {
    // Any button dismisses.
    exit();
  }
}

function finish() {
  const won = game.wins > game.losses;
  game.phase = "result";
  // Apply outcome to pet stats.
  mutate((s: EggState) =>
    won
      ? {
          ...s,
          happyF: Math.min(4, s.happyF + 2),
          weight: Math.max(1, s.weight - 1),
          happyZeroSince: null,
        }
      : { ...s, happyF: Math.max(0, s.happyF - 1) },
  );
  // Auto-dismiss after a moment.
  setTimeout(exit, 1200);
}

function exit() {
  game.active = false;
  game.phase = "idle";
  // Return menu to the icon strip.
  import("./menu.ts").then((m) => {
    const menu = m.getMenu();
    menu.screen = "icons";
  });
}
