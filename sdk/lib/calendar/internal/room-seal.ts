// The password of an event's Buzz room, as the event's file has it: sealed
// with a key made from the user's own identity (own-seal.ts). So whoever reads
// the file, or gets a copy of it, has no password, while every desktop with
// that identity has it. In memory an event has the password itself, and an
// invitation says it to the people invited (a letter is sealed for each).

import { loadOrCreate } from "../../../system/identity/internal/keys.ts";
import { openOwn, sealOwn } from "../../../system/identity/internal/own-seal.ts";
import type { BuzzMeeting } from "./meeting.ts";

const LABEL = "yore-calendar-room-v1";

export function sealPassword(
  identity: Uint8Array,
  event: string,
  room: string,
  password: string,
): Promise<string> {
  return sealOwn(identity, LABEL, [event, room], password);
}

/** The password, or null: it was sealed with another identity, or for another
 *  event. */
export function openPassword(
  identity: Uint8Array,
  event: string,
  room: string,
  sealed: string,
): Promise<string | null> {
  return openOwn(identity, LABEL, [event, room], sealed);
}

interface WithRoom {
  id: string;
  meeting?: BuzzMeeting | null;
}

/** Whether an event, as its file has it, says its room's password outright, as
 *  every file did once. */
export function tellsPassword(stored: WithRoom): boolean {
  return !!stored.meeting?.password;
}

/** The event as its file is to have it. */
export async function withRoomSealed(event: WithRoom): Promise<Record<string, unknown>> {
  const { meeting } = event;
  if (!meeting) return { ...event };
  const { kind, room, password, sealed } = meeting;
  const text = password
    ? await sealPassword((await loadOrCreate()).nostrPrivKey, event.id, room, password)
    : sealed;
  return { ...event, meeting: { kind, room, ...(text ? { sealed: text } : {}) } };
}

/** The event with its room's password, from its file. One that this identity
 *  cannot open stays sealed, and its password is empty. */
export async function withRoomOpened<T extends WithRoom>(stored: T): Promise<T> {
  const { meeting } = stored;
  if (!meeting || meeting.password) return stored;
  const { kind, room, sealed } = meeting;
  if (typeof sealed !== "string") return { ...stored, meeting: { kind, room, password: "" } };
  const identity = await loadOrCreate().catch(() => null);
  const password = identity && (await openPassword(identity.nostrPrivKey, stored.id, room, sealed));
  return {
    ...stored,
    meeting: password ? { kind, room, password } : { kind, room, password: "", sealed },
  };
}
