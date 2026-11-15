// Local "what is this user doing right now" broker. Apps publish their
// activity (Amp → music; the session-owned game observer → game window open),
// Buzz presence subscribes and folds it into its broadcast payload.
//
// Decoupled both ways: Amp never imports Buzz, Buzz never
// imports Amp. No persistence — activity is ephemeral session state.

import { property as busProperty } from "../../bus.ts";

// Bus property holding the current activity snapshot. Subscribers get
// the full activity object on each change.
export const TOPIC_ACTIVITY = "yore.activity";

/** A busy interval announced by any program, using the desktop clock from `sdk/std/time`. */
export interface ActivityMeeting {
  until: number;
  label: string | null;
}

interface Activity {
  music: { title: string } | null;
  game: { id: string; label: string } | null;
  meeting: ActivityMeeting | null;
}

export const activityProp = busProperty<Activity>(TOPIC_ACTIVITY, {
  music: null,
  game: null,
  meeting: null,
});

export function setMusic(track: { title: string } | null) {
  const cur = activityProp.get();
  activityProp.set({ ...cur, music: track || null });
}

export function clearMusic() {
  const cur = activityProp.get();
  if (cur.music === null) return;
  activityProp.set({ ...cur, music: null });
}

/** Tell presence that this user is busy until a desktop-clock time. */
export function setMeeting(meeting: ActivityMeeting | null): void {
  if (meeting === null) {
    clearMeeting();
    return;
  }
  if (!Number.isFinite(meeting.until)) throw new RangeError("Meeting end must be finite");
  const label =
    typeof meeting.label === "string" ? meeting.label.trim().slice(0, 80) || null : null;
  const cur = activityProp.get();
  if (cur.meeting?.until === meeting.until && cur.meeting.label === label) return;
  activityProp.set({ ...cur, meeting: { until: meeting.until, label } });
}

export function clearMeeting(): void {
  const cur = activityProp.get();
  if (cur.meeting === null) return;
  activityProp.set({ ...cur, meeting: null });
}

export function getActivity() {
  return activityProp.get();
}
