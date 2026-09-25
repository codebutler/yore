// Hearts store — the small headless seam the view/index read instead of
// reaching into card-engine directly. The GAME itself (dealing, AI, rules,
// scoring, the in-board status/score/pass overlays) lives in hearts.ts
// (unchanged .js) and the DOM board is owned by hearts-window.ts; there is no
// app-level reactive game state to hold here beyond the shared mute flag, which
// this module wraps so nothing else imports card-engine/sfx for it.
//
// NOTE: this imports card-engine/sfx.js, which reads localStorage at module
// load, so this module is NOT bun-tested (the headless-import rule). Pure,
// testable helpers live in solitaire/store.ts; hearts has none worth a test.

import { isMuted, setMuted } from "../../../sdk/lib/cards/sfx.ts";

export const GAME_ID = "hearts";

export function muted(): boolean {
  return isMuted();
}

/** Flip the shared mute flag and return the new state (for the view signal). */
export function toggleMuted(): boolean {
  setMuted(!isMuted());
  return isMuted();
}
