// What a calendar book stands on: the store of events and calendars, the
// invitations it sends, free/busy, and the calendar actions that reach other
// desktops. desktop.ts makes the desktop's (the real store, YorePost,
// YoreNet, sync and sharing); testing.ts makes one in memory for tests. The
// book (book.ts) holds what a program asks for on top: the views, the
// editor's fields and the save/delete rules.

import type { ClockText } from "../../../system/time-format/internal/clock-text.ts";
import type { PublishState } from "../../calendar.ts";
import type { Answer } from "./free-busy.ts";
import type { Attendee, CalendarEventRecord, CalendarFolder } from "./store.ts";

/** Who the user is. */
export interface CoreIdentity {
  readonly pubkey: string;
  readonly name: string;
}

/** Someone the user can invite. */
export interface CorePerson {
  readonly pubkey: string;
  readonly name: string;
  readonly online: boolean;
}

/** A calendar with what the desktop knows about it besides its file. */
export interface CoreFolder extends CalendarFolder {
  /** Whether its folder is syncing now. */
  readonly syncing: boolean;
  /** Whether it is shared with other desktops, and whether the user shares it. */
  readonly share: { readonly owner: boolean } | null;
}

/** The engine under a book. */
export interface CalendarCore {
  now(): number;
  /** Writes the times a book shows, as its reader reads them. */
  readonly text: Pick<ClockText, "timeText" | "dateTimeText">;
  me(): Promise<CoreIdentity>;
  /** Every event shown (a conflict's chosen version), with its calendar. */
  events(): CalendarEventRecord[];
  /** Events in My Calendar only (free/busy never tells about shared ones). */
  ownEvents(): CalendarEventRecord[];
  event(id: string): CalendarEventRecord | null;
  folders(): CoreFolder[];
  newId(): string;
  randomBytes(n: number): Uint8Array;
  create(
    data: Partial<CalendarEventRecord> & Pick<CalendarEventRecord, "dtStart" | "dtEnd">,
    calendarId: string,
  ): Promise<CalendarEventRecord | null>;
  update(id: string, patch: Partial<CalendarEventRecord>): Promise<CalendarEventRecord | null>;
  remove(id: string): Promise<void>;
  move(id: string, calendarId: string): Promise<void>;
  resolveConflict(id: string, keepPath: string): Promise<void>;

  sendInvite(event: CalendarEventRecord, people: { pubkey: string; name: string }[]): Promise<void>;
  sendUpdate(
    event: CalendarEventRecord,
    excluded: string[],
    previous: CalendarEventRecord,
  ): Promise<void>;
  sendCancel(event: CalendarEventRecord): Promise<void>;
  sendCancelTo(event: CalendarEventRecord, removed: Attendee[], sequence: number): Promise<void>;
  sendCounter(event: CalendarEventRecord, dtStart: number, dtEnd: number): Promise<void>;
  respond(event: CalendarEventRecord, status: "accepted" | "declined"): Promise<void>;
  openRoom(event: CalendarEventRecord, dtStart: number, dtEnd: number): Promise<void>;

  people(): Promise<CorePerson[]>;
  audience(): string;
  setAudience(value: string): void;
  ask(pubkeys: string[], start: number, end: number): Promise<Record<string, Answer>>;
  cachedAnswer(pubkey: string, start: number, end: number): Answer | null;

  /** The calendars the user hid (gone ones dropped). */
  hidden(): string[];
  setHidden(ids: string[]): void;
  createCalendar(name: string, color: string): Promise<void>;
  setCalendarInfo(id: string, patch: { name?: string; color?: string }): Promise<void>;
  inviteLink(id: string): Promise<string>;
  shareWith(id: string, pubkeys: string[]): Promise<void>;
  stopSharing(id: string): Promise<void>;
  leave(id: string, trash: boolean): Promise<void>;
  publishState(): Omit<PublishState, "shared">;
  published(id: string): { path: string; shared: boolean } | null;
  publish(id: string, busyOnly: boolean, notes: boolean): Promise<string>;
  stopPublishing(id: string): Promise<void>;
  unsubscribe(id: string): Promise<void>;
  refresh(id: string): Promise<void>;
  offerLink(url: string): { name: string; problem: string };
  joinLink(url: string): Promise<string>;
  offerFile(
    path: string,
  ): Promise<{ name: string; from: string; problem: string; already: boolean }>;
  subscribe(path: string): Promise<void>;

  /** Calls `fn` on every change to events or calendars; returns its stop. */
  onChange(fn: (kind: string, id: string) => void): () => void;
  /** Lets go of one book (the last stops the engine). */
  release(): void;
}
