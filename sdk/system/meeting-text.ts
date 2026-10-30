/** Buddy-list wording for a current meeting, using the viewer's local wall time. */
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

/** Away messages travel as text, so omit the sender's time-zone-specific clock. */
export function meetingAwayText(label: string | null | undefined): string {
  const clean = typeof label === "string" ? label.trim().slice(0, 80) : "";
  return clean ? `In a meeting: ${clean}` : "In a meeting";
}
