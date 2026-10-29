/** Pure meeting-room policy, shared by Calendar's editor, tray and wire parser. */
export interface BuzzMeeting {
  kind: "buzz-room";
  room: string;
  password: string;
}

export interface MeetingInstance {
  id: string;
  parentId?: string;
  originalStart?: number;
  dtStart: number;
  dtEnd: number;
  meeting?: BuzzMeeting | null;
}

export function roomNameFor(eventId: string): string {
  return `cal-${eventId.replaceAll("-", "").slice(0, 12).toLowerCase()}`;
}

export function newPassword(randomBytes: Uint8Array): string {
  if (randomBytes.length !== 16) throw new Error("A room password needs 16 random bytes");
  return [...randomBytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function parseMeeting(raw: unknown): BuzzMeeting | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (value.kind !== "buzz-room") return null;
  if (typeof value.room !== "string" || !/^cal-[a-z0-9]{1,64}$/.test(value.room)) return null;
  if (typeof value.password !== "string" || !/^[0-9a-f]{32}$/i.test(value.password)) return null;
  return { kind: "buzz-room", room: value.room, password: value.password };
}

export function meetingPhase(
  instance: Pick<MeetingInstance, "dtStart" | "dtEnd">,
  at: number,
): "later" | "soon" | "live" | "over" {
  if (at >= instance.dtEnd) return "over";
  if (at >= instance.dtStart) return "live";
  return at >= instance.dtStart - 5 * 60_000 ? "soon" : "later";
}

/** Wording for the notice at the moment it actually appears. */
export function reminderTiming(
  instance: Pick<MeetingInstance, "dtStart" | "dtEnd">,
  at: number,
): string | null {
  const phase = meetingPhase(instance, at);
  if (phase === "over") return null;
  if (phase === "live") {
    const minutes = Math.floor((at - instance.dtStart) / 60_000);
    return minutes ? `started ${minutes} minute${minutes === 1 ? "" : "s"} ago` : "starts now";
  }
  const minutes = Math.max(1, Math.ceil((instance.dtStart - at) / 60_000));
  return `starts in ${minutes} minute${minutes === 1 ? "" : "s"}`;
}

export function nextReminder<T extends MeetingInstance>(
  instances: readonly T[],
  at: number,
  fired: ReadonlySet<string>,
): { at: number; key: string; instance: T } | null {
  let next: { at: number; key: string; instance: T } | null = null;
  for (const instance of instances) {
    if (!instance.meeting || meetingPhase(instance, at) === "over") continue;
    const key = `${instance.parentId || instance.id}:${instance.originalStart ?? instance.dtStart}`;
    if (fired.has(key)) continue;
    const reminderAt = Math.max(at, instance.dtStart - 5 * 60_000);
    if (!next || reminderAt < next.at) next = { at: reminderAt, key, instance };
  }
  return next;
}

export function peopleInside(
  roster: readonly { pubkey: string; screenName: string; rooms: readonly string[] }[],
  room: string,
  me: string,
): string[] {
  return roster
    .filter((person) => person.pubkey !== me && person.rooms.includes(room))
    .map((person) => person.screenName || person.pubkey.slice(0, 12));
}

export function insideText(names: readonly string[]): string {
  if (!names.length) return "Nobody's there yet";
  if (names.length === 1) return `${names[0]} is already inside`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are already inside`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} others are already inside`;
}
