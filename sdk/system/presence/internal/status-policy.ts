import type { ActivityMeeting } from "../../awareness/internal/activity.ts";
import { meetingAwayText } from "../../meeting-text.ts";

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

/** Screensaver wins while active; a manual choice wins for the rest of the episode. */
export function visibleStatus(state: StatusState, at: number): { status: string; awayMsg: string } {
  if (state.chosenStatus === "invisible") return { status: "invisible", awayMsg: "" };
  if (state.saver && (state.chosenStatus === "available" || state.chosenStatus === "idle"))
    return { status: "away", awayMsg: state.saverAwayMsg };
  const meeting = state.meeting;
  const meetingActive =
    state.autoAway &&
    !state.meetingSuppressed &&
    (state.chosenStatus === "available" || state.chosenStatus === "idle") &&
    !!meeting &&
    meeting.until > at;
  if (meetingActive)
    return {
      status: "away",
      awayMsg: state.shareMeetings ? meetingAwayText(meeting.label) : "",
    };
  if (state.idle && state.chosenStatus === "available") return { status: "idle", awayMsg: "" };
  return {
    status: state.chosenStatus,
    awayMsg: state.chosenStatus === "away" ? state.chosenAwayMsg : "",
  };
}
