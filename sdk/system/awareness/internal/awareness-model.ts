// Pure awareness helpers + snapshot types. DOM-free leaf — safe under bun test
// and the no-DOM gate. The live bus property + installAwareness() live in
// awareness.ts so they can touch window-manager / document.

/** Max characters kept for document.text / selection on the bus. */
export const DOC_TEXT_CAP = 12_000;

export type AwarenessFocus = {
  appId: string;
  windowId: string | null;
  title: string;
};

export type AwarenessDocument = {
  appId: string;
  path: string | null | undefined;
  title: string;
  dirty: boolean;
  text: string;
  selection: string | null;
};

export type AwarenessCalendar = {
  eventsToday: number;
  /** Absolute start (ms, era-pinned timeline). Consumers derive minutes via minutesUntil(). */
  nextEvent: { title: string; dtStart: number } | null;
};

export type AwarenessSnapshot = {
  focus: AwarenessFocus | null;
  document: AwarenessDocument | null;
  activity: { music: { title: string } | null; game: { id: string; label: string } | null };
  mail: { unread: number };
  calendar: AwarenessCalendar;
  tasks: { dueToday: number };
  network: string;
  idleMs: number;
  screensaver: boolean;
  modalOpen: boolean;
  updatedAt: number;
};

export const EMPTY_CALENDAR: AwarenessCalendar = { eventsToday: 0, nextEvent: null };

export function emptySnapshot(): AwarenessSnapshot {
  return {
    focus: null,
    document: null,
    activity: { music: null, game: null },
    mail: { unread: 0 },
    calendar: { ...EMPTY_CALENDAR },
    tasks: { dueToday: 0 },
    network: "offline",
    idleMs: 0,
    screensaver: false,
    modalOpen: false,
    updatedAt: Date.now(),
  };
}

/** Truncate long document payloads for the bus / proactive prompts. */
export function truncateDocText(text: string, cap: number = DOC_TEXT_CAP): string {
  if (text.length <= cap) return text;
  return text.slice(0, cap) + "\n…[truncated]";
}

/** Minutes from `fromMs` to `dtStart` (ms). Negative if past. */
export function minutesUntil(dtStart: number, fromMs: number): number {
  return Math.round((dtStart - fromMs) / 60_000);
}
