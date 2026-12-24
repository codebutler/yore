// Local "what is the user doing" broker for proactive helpers (Butler) and
// any other subscriber that wants a session snapshot. Apps publish into it
// and read it here; the shell feeds it focus / idle / network / screensaver
// signals (shell/awareness.ts). This module stays a light re-export, so a
// headless test can import it.
//
// Document text is intentionally allowed: Butler's model is on-device.

import {
  TOPIC_AWARENESS,
  awarenessProp,
  clearDocumentContext,
  getAwareness,
  isAwarenessReported,
  minutesUntilEra,
  setCalendarAwareness,
  setDocumentContext,
  setMailUnread,
  setTasksDueToday,
  truncateDocText,
  DOC_TEXT_CAP,
  emptySnapshot,
} from "./awareness/internal/awareness-state.ts";
import { minutesUntil as minutesUntilPure } from "./awareness/internal/awareness-model.ts";

export {
  TOPIC_AWARENESS,
  awarenessProp,
  clearDocumentContext,
  getAwareness,
  isAwarenessReported,
  setCalendarAwareness,
  setDocumentContext,
  setMailUnread,
  setTasksDueToday,
  truncateDocText,
  DOC_TEXT_CAP,
  emptySnapshot,
  minutesUntilEra,
};

export type {
  AwarenessCalendar,
  AwarenessDocument,
  AwarenessFocus,
  AwarenessSnapshot,
} from "./awareness/internal/awareness-state.ts";

/** Minutes from the era-pinned clock to `dtStart` (ms). Negative if past. */
export function minutesUntil(dtStart: number, fromMs?: number): number {
  if (fromMs !== undefined) return minutesUntilPure(dtStart, fromMs);
  return minutesUntilEra(dtStart);
}

// Also for programs, from the implementation:
export {
  activityProp,
  clearMusic,
  setMusic,
  clearMeeting,
  setMeeting,
} from "./awareness/internal/activity.ts";
export type { ActivityMeeting } from "./awareness/internal/activity.ts";
