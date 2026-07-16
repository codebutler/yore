// A/B/C menu state machine.
//
// The LCD has one persistent UI: the icon strip across the top. A cycles
// the cursor forward, C backward, B selects. The selected icon either
// runs a one-shot action (Light, Bath, Med, Clean, Discipline, Acknowledge)
// or opens a sub-screen (Meal → meal/snack, Stats, Play). Stats drills
// further into Graveyard via B.
//
// State is read by render.js to draw the cursor highlight and sub-screens,
// and mutated by handleButton when buttons are pressed. The render loop
// redraws every frame, so menu changes are visible without any explicit
// re-render call here.

import { ICONS } from "./sprites.ts";
import { getState, mutate } from "./state.ts";

const menu = {
  cursor: 0, // index into ICONS
  screen: "icons", // 'icons' | 'food' | 'stats' | 'graveyard' | 'minigame'
  foodCursor: 0, // 0 = meal, 1 = snack
};

export function getMenu() {
  return menu;
}

// Lazy-imported to break the menu ↔ minigame import cycle.
let minigameMod: typeof import("./minigame.ts") = null;
async function getMinigameMod() {
  if (!minigameMod) minigameMod = await import("./minigame.ts");
  return minigameMod;
}

let soundsMod: typeof import("./sounds.ts") = null;
async function getSoundsMod() {
  if (!soundsMod) soundsMod = await import("./sounds.ts");
  return soundsMod;
}

// Single entry point from index.js. Routes the button by current screen.
export function handleButton(label: string) {
  const state = getState();
  if (!state) return;
  if (menu.screen === "icons") return handleIcons(label, state);
  if (menu.screen === "food") return handleFood(label, state);
  if (menu.screen === "stats") return handleStats(label);
  if (menu.screen === "graveyard") return handleGraveyard(label);
  if (menu.screen === "minigame") {
    getMinigameMod().then((m) => m.onButton(label));
  }
}

function handleIcons(label: string, state: any) {
  if (label === "A") {
    menu.cursor = (menu.cursor + 1) % ICONS.length;
    return;
  }
  if (label === "C") {
    menu.cursor = (menu.cursor - 1 + ICONS.length) % ICONS.length;
    return;
  }
  if (label !== "B") return;
  switch (ICONS[menu.cursor].id) {
    case "meal":
      menu.screen = "food";
      menu.foodCursor = 0;
      return;
    case "light":
      doToggleLights(state);
      return;
    case "play":
      doStartPlay(state);
      return;
    case "med":
      doMedicine(state);
      return;
    case "bath":
      doClean(state);
      return;
    case "stats":
      menu.screen = "stats";
      return;
    case "attention":
      doAcknowledge(state);
      return;
    case "discipline":
      doDiscipline(state);
      return;
  }
}

function handleFood(label: string, state: any) {
  if (label === "A") {
    menu.foodCursor = (menu.foodCursor + 1) % 2;
    return;
  }
  if (label === "C") {
    menu.screen = "icons";
    return;
  }
  if (label === "B") {
    if (menu.foodCursor === 0) doMeal(state);
    else doSnack(state);
    menu.screen = "icons";
  }
}

function handleStats(label: string) {
  // B drills into the graveyard; A or C returns to icons.
  if (label === "B") menu.screen = "graveyard";
  else menu.screen = "icons";
}

function handleGraveyard(label: any) {
  // Any button returns to icons — the graveyard is read-only.
  if (label) menu.screen = "icons";
}

// ── care actions ───────────────────────────────────────────────────────

function doMeal(state: { stage: string; asleep: any; hungerF: number; weight: number; }) {
  if (state.stage === "egg" || state.stage === "dead" || state.asleep) return;
  if (state.hungerF >= 4 || state.weight >= 90) {
    // Refused — overfeeding counts as a care mistake.
    mutate((s: { careMistakes: number; }) => ({ ...s, careMistakes: s.careMistakes + 1 }));
    return;
  }
  mutate((s: { hungerF: number; weight: number; attention: string; }) => ({
    ...s,
    hungerF: Math.min(4, s.hungerF + 2),
    weight: s.weight + 1,
    hungerZeroSince: null,
    attention: s.attention === "hunger" ? null : s.attention,
  }));
  getSoundsMod().then((m) => m.munch());
}

function doSnack(state: { stage: string; asleep: any; }) {
  if (state.stage === "egg" || state.stage === "dead" || state.asleep) return;
  mutate((s: { happyF: number; weight: number; discipline: number; attention: string; }) => ({
    ...s,
    happyF: Math.min(4, s.happyF + 1),
    weight: s.weight + 2,
    discipline: Math.max(0, s.discipline - 2),
    happyZeroSince: null,
    attention: s.attention === "happy" ? null : s.attention,
  }));
  getSoundsMod().then((m) => m.munch());
}

function doToggleLights(state: { stage: string; }) {
  if (state.stage === "egg" || state.stage === "dead") return;
  mutate((s: { lightsOn: any; }) => ({ ...s, lightsOn: !s.lightsOn }));
}

function doStartPlay(state: { stage: string; asleep: any; }) {
  if (state.stage === "egg" || state.stage === "baby" || state.stage === "dead") return;
  if (state.asleep) return;
  menu.screen = "minigame";
  getMinigameMod().then((m) => m.startGame());
}

function doMedicine(state: { stage: string; sickness: any; }) {
  if (state.stage === "egg" || state.stage === "dead") return;
  if (!state.sickness) return;
  // 60% chance to cure per dose — encourages a couple of taps.
  if (Math.random() < 0.6) {
    mutate((s: { attention: string; }) => ({
      ...s,
      sickness: false,
      sickSince: null,
      attention: s.attention === "sick" ? null : s.attention,
    }));
  }
}

function doClean(state: { poops: number; }) {
  if (state.poops <= 0) return;
  mutate((s: { poops: number; attention: string; }) => ({
    ...s,
    poops: Math.max(0, s.poops - 1),
    attention: s.attention === "poop" && s.poops <= 1 ? null : s.attention,
  }));
}

function doAcknowledge(state: { attention: any; }) {
  // Clears the in-LCD attention flag for benign needs. Doesn't fix the
  // underlying stat — just stops the beep until things get worse again.
  if (state.attention) mutate((s: any) => ({ ...s, attention: null }));
}

function doDiscipline(state: { stage: string; asleep: any; attention: string; }) {
  if (state.stage === "egg" || state.stage === "dead" || state.asleep) return;
  // Scolding when the pet wasn't asking for anything raises discipline
  // (it learns boundaries). Scolding when it actually had a real need
  // lowers discipline (you misread it).
  const wasNeedy = state.attention != null && state.attention !== "misbehaved";
  mutate((s: { discipline: number; careMistakes: number; attention: string; }) =>
    wasNeedy
      ? { ...s, discipline: Math.max(0, s.discipline - 10), careMistakes: s.careMistakes + 1 }
      : {
          ...s,
          discipline: Math.min(100, s.discipline + 5),
          attention: s.attention === "misbehaved" ? null : s.attention,
        },
  );
}
