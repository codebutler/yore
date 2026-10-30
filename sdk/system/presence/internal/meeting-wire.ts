import type { ActivityMeeting } from "../../awareness/internal/activity.ts";

const MAX_AHEAD = 24 * 60 * 60_000;

/** Convert the desktop's pinned clock to real epoch milliseconds for presence. */
export function encodeMeeting(
  meeting: ActivityMeeting | null,
  realNow: number,
  deskNow: number,
): { meetingUntil?: number; meetingLabel?: string } {
  if (!meeting || !Number.isFinite(meeting.until)) return {};
  const remaining = meeting.until - deskNow;
  if (remaining <= 0 || remaining > MAX_AHEAD) return {};
  return {
    meetingUntil: realNow + remaining,
    ...(meeting.label ? { meetingLabel: meeting.label.trim().slice(0, 80) } : {}),
  };
}

/** Validate untrusted meeting fields from another lobby peer. */
export function decodeMeeting(
  raw: { meetingUntil?: unknown; meetingLabel?: unknown },
  realNow: number,
): { meetingUntil: number; meetingLabel: string } {
  const until = raw.meetingUntil;
  if (
    typeof until !== "number" ||
    !Number.isFinite(until) ||
    until <= realNow ||
    until > realNow + MAX_AHEAD
  )
    return { meetingUntil: 0, meetingLabel: "" };
  const label = typeof raw.meetingLabel === "string" ? raw.meetingLabel.trim().slice(0, 80) : "";
  return { meetingUntil: until, meetingLabel: label };
}
