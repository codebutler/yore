import type { ActivityMeeting } from "../../awareness/internal/activity.ts";

export interface StatusState {
  chosenStatus: string;
  chosenAwayMsg: string;
  idle: boolean;
  saver: boolean;
  saverAwayMsg: string;
  meeting: ActivityMeeting | null;
  meetingSuppressed: boolean;
  autoAway: boolean;
  shareMeetings: boolean;
}

export type StatusEvent =
  | { type: "manual"; status: string; awayMsg: string }
  | { type: "idle" | "activity" }
  | { type: "saver"; active: boolean; awayMsg?: string }
  | { type: "meeting"; meeting: ActivityMeeting | null }
  | { type: "preferences"; autoAway: boolean; shareMeetings: boolean };

export function initialStatus(): StatusState {
  return {
    chosenStatus: "available",
    chosenAwayMsg: "",
    idle: false,
    saver: false,
    saverAwayMsg: "",
    meeting: null,
    meetingSuppressed: false,
    autoAway: false,
    shareMeetings: true,
  };
}

/** A meeting episode lasts from the first non-null activity through the next null. */
export function reduceStatus(state: StatusState, event: StatusEvent): StatusState {
  switch (event.type) {
    case "manual":
      return {
        ...state,
        chosenStatus: event.status,
        chosenAwayMsg: event.awayMsg,
        idle: false,
        saver: false,
        meetingSuppressed: state.meeting !== null,
      };
    case "idle":
      return state.chosenStatus === "available" ? { ...state, idle: true } : state;
    case "activity":
      return state.idle ? { ...state, idle: false } : state;
    case "saver":
      return {
        ...state,
        saver: event.active,
        saverAwayMsg: event.active ? event.awayMsg || "" : "",
      };
    case "meeting":
      return {
        ...state,
        meeting: event.meeting,
        meetingSuppressed: event.meeting === null ? false : state.meetingSuppressed,
      };
    case "preferences":
      return { ...state, autoAway: event.autoAway, shareMeetings: event.shareMeetings };
  }
}

/** Format only the event's already-approved label; null never reveals its title. */
export function meetingText(
  until: number,
  label: string | null | undefined,
  nowMs: number,
): string {
  if (!Number.isFinite(until) || until <= nowMs) return "";
  const end = new Date(until);
  const today = new Date(nowMs);
  const sameDay =
    end.getFullYear() === today.getFullYear() &&
    end.getMonth() === today.getMonth() &&
    end.getDate() === today.getDate();
  const time = end.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const day = sameDay ? "" : end.toLocaleDateString("en-US", { weekday: "short" }) + " ";
  const clean = typeof label === "string" ? label.trim().slice(0, 80) : "";
  return clean ? `${clean} · until ${day}${time}` : `In a meeting until ${day}${time}`;
}

/** Screensaver wins while active; a manual choice wins for the rest of the episode. */
export function visibleStatus(state: StatusState, at: number): { status: string; awayMsg: string } {
  if (state.chosenStatus === "invisible") return { status: "invisible", awayMsg: "" };
  if (state.saver && (state.chosenStatus === "available" || state.chosenStatus === "idle"))
    return { status: "away", awayMsg: state.saverAwayMsg };
  const meetingActive =
    state.autoAway &&
    !state.meetingSuppressed &&
    (state.chosenStatus === "available" || state.chosenStatus === "idle") &&
    !!state.meeting &&
    state.meeting.until > at;
  if (meetingActive)
    return {
      status: "away",
      awayMsg: state.shareMeetings
        ? meetingText(state.meeting!.until, state.meeting!.label, at)
        : "",
    };
  if (state.idle && state.chosenStatus === "available") return { status: "idle", awayMsg: "" };
  return {
    status: state.chosenStatus,
    awayMsg: state.chosenStatus === "away" ? state.chosenAwayMsg : "",
  };
}
