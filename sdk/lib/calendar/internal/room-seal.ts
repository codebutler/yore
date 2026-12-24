// The password of an event's Buzz room, as the event's file has it: sealed
// with a key made from the user's own identity (own-seal.ts). So whoever reads
// the file, or gets a copy of it, has no password, while every desktop with
// that identity has it. In memory an event has the password itself, and an
// invitation says it to the people invited (a letter is sealed for each).
//
// In a calendar that is shared the password is not sealed: whoever has the
// calendar is to join its meetings, and could not open what somebody else sealed.

import { loadOrCreate } from "../../../system/identity/internal/keys.ts";
import {
  openForUser,
  openOwn,
  sealFor,
  sealOwn,
  type TextFor,
} from "../../../system/identity/internal/own-seal.ts";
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

/** The event as its file is to have it, in a calendar only the user has. */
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
  const password = await openForUser(LABEL, [stored.id, room], sealed);
  return {
    ...stored,
    meeting: password ? { kind, room, password } : { kind, room, password: "", sealed },
  };
}

/** The text of an event's file as the identity `to` is to have it, where that of
 *  `by` sealed its room's password. */
export async function eventFileFor(
  text: string,
  to: Uint8Array | null,
  by: Uint8Array | null,
): Promise<TextFor> {
  let event: Partial<WithRoom> | null;
  try {
    event = JSON.parse(text) as Partial<WithRoom> | null;
  } catch {
    event = null;
  }
  const meeting = event?.meeting;
  if (typeof event?.id !== "string" || typeof meeting?.sealed !== "string" || meeting.password)
    return { text, closed: false };
  const { room, sealed } = meeting;
  const anew = to && (await sealFor(to, by, LABEL, [event.id, room], sealed));
  if (!anew) return { text, closed: true };
  return {
    text:
      anew === sealed ? text : JSON.stringify({ ...event, meeting: { ...meeting, sealed: anew } }),
    closed: false,
  };
}
