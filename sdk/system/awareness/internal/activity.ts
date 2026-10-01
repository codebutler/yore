// Local "what is this user doing right now" broker. Apps publish their
// activity (Amp → music; the session-owned game observer → game window open),
// Buzz presence subscribes and folds it into its broadcast payload.
//
// Decoupled both ways: Amp never imports Buzz, Buzz never
// imports Amp. No persistence — activity is ephemeral session state.

import { property as busProperty } from "../../bus.ts";

// Bus property holding the current activity snapshot. Subscribers get
// the full { music, game } object on each change.
export const TOPIC_ACTIVITY = "yore.activity";

interface Activity {
  music: { title: string } | null;
  game: { id: string; label: string } | null;
}

export const activityProp = busProperty<Activity>(TOPIC_ACTIVITY, { music: null, game: null });

export function setMusic(track: { title: string } | null) {
  const cur = activityProp.get();
  activityProp.set({ ...cur, music: track || null });
}

export function clearMusic() {
  const cur = activityProp.get();
  if (cur.music === null) return;
  activityProp.set({ ...cur, music: null });
}

export function getActivity() {
  return activityProp.get();
}
