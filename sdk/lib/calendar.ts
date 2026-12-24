// Calendar: the desktop's calendars and events, the same in TypeScript and
// Wren; the Calendar app is a program over it. The engine is
// calendar/internal/: the event store (one JSON file per event under
// /Home/Library/calendar, read and written exactly as the native Calendar
// app kept them), recurrence, iCalendar files, invitations over YorePost,
// free/busy over YoreNet, shared, published and subscribed calendars, and
// the reminders. What the views show (the month's weeks, the timeline's
// blocks, the agenda's rows) comes ready to bind, worked out in local time.

/**
 * Calendar: read and change the user's calendars and events, invite people to events, and find a time everyone is free.
 *
 * Events live in calendars: My Calendar, calendars of the user's own,
 * calendars shared with other desktops (everyone with the link can read and
 * change them), and read-only calendars subscribed from a neighbor's
 * published file. An event in My Calendar can invite people: they get a
 * YorePost card with Accept and Decline, and their answers come back to it.
 * Times are milliseconds since 1970, read in local time. The first time a
 * program opens the calendar, the user is asked whether it may read and
 * change their calendar and send invitations as them.
 *
 * @example
 * ```wren
 * import "lib/calendar" for Calendar
 * var cal = Calendar.open()
 * System.print(cal.calendars()[0].name) //> My Calendar
 * cal.close()
 * ```
 *
 * @example
 * ```ts
 * import { open } from "../../sdk/lib/calendar.ts";
 * const cal = await open();
 * console.log(cal.calendars().length);
 * cal.close();
 * ```
 *
 * @wren-service Calendar
 */

import type { Program } from "../system/program/internal/program.ts";
import type { Color } from "../std/color.ts";
import { checkProgramMay } from "../system/scripting/internal/permissions.ts";
import { CalendarBook, bookFor } from "./calendar/internal/book.ts";
import { CATEGORIES } from "./calendar/internal/categories.ts";
import * as views from "./calendar/internal/views.ts";
import { Color as Colors } from "../std/color.ts";

export { CalendarBook };

/** One calendar, as the calendars list shows it. */
export interface CalendarInfo {
  /** Its id ("mine" for My Calendar). */
  readonly id: string;
  /** Its name. */
  readonly name: string;
  /** Its colour. */
  readonly color: Color;
  /** "mine", "local" (the user's own), "shared" (synced with other desktops), "subscription" (read-only, from a neighbor) or "pending" (joining). */
  readonly kind: "mine" | "local" | "shared" | "subscription" | "pending";
  /** A line under its name: why a subscription is out of date, "Joining…", or "". */
  readonly note: string;
  /** What its badges say when pointed at: where it is published, where it is subscribed from. */
  readonly detail: string;
  /** Whether its folder is syncing with another desktop now. */
  readonly syncing: boolean;
  /** Whether it is published to Neighbors. */
  readonly published: boolean;
  /** Whether its events can be changed here. */
  readonly writable: boolean;
}

/** One event (one occurrence of a recurring one) on a view. */
export interface CalendarChip {
  /** The occurrence's key: its event's id and its original start. */
  readonly key: string;
  /** The event's id (a recurring event's series). */
  readonly eventId: string;
  /** A recurring event's occurrence (its original start), or 0. */
  readonly occurrence: number;
  /** What the chip says ("9:00 AM Standup"). */
  readonly label: string;
  /** What it says when pointed at: the title, its times and its place. */
  readonly tooltip: string;
  /** The category's colour. */
  readonly color: Color;
  /** The calendar's colour when the event is in a calendar other than My Calendar, else null. */
  readonly calendarColor: Color | null;
  /** Whether two desktops changed it at once and a version must be chosen. */
  readonly conflict: boolean;
  /** When it starts. */
  readonly start: number;
  /** When it ends. */
  readonly end: number;
  /** Whether it lasts whole days. */
  readonly allDay: boolean;
}

/** One day of a month grid. */
export interface CalendarDay {
  /** Its local midnight. */
  readonly start: number;
  /** Its day of the month ("9"). */
  readonly label: string;
  /** Its full date ("Mon, Jun 9, 2003"). */
  readonly tooltip: string;
  /** Whether it belongs to the month before or after. */
  readonly outside: boolean;
  /** Whether it is today. */
  readonly today: boolean;
  /** Whether it is the day the views are on. */
  readonly focused: boolean;
  /** Its first three events. */
  readonly chips: CalendarChip[];
  /** How many more events it has. */
  readonly more: number;
  /** "+ 2 more", or "". */
  readonly moreLabel: string;
  /** The first event not shown, or null. */
  readonly firstHidden: CalendarChip | null;
  /** Whether it has any event. */
  readonly busy: boolean;
}

/** A row of seven days, Sunday first. */
export interface CalendarWeek {
  /** Its days. */
  readonly days: CalendarDay[];
}

/** One day's column in the week or day timeline. */
export interface CalendarColumn {
  /** Its local midnight. */
  readonly start: number;
  /** Its weekday ("Mon"). */
  readonly weekday: string;
  /** Its date ("6/9"). */
  readonly date: string;
  /** Whether it is today. */
  readonly today: boolean;
  /** Its first two all-day events. */
  readonly allDay: CalendarChip[];
  /** How many more all-day events it has. */
  readonly moreAllDay: number;
}

/** A timed event's block on the timeline. */
export interface CalendarBlock {
  /** The event. */
  readonly chip: CalendarChip;
  /** Which column it is in, from 0. */
  readonly column: number;
  /** Pixels from the top of the hours. */
  readonly top: number;
  /** Its height in pixels. */
  readonly height: number;
  /** Its start time ("9:00 AM"). */
  readonly time: string;
}

/** The week or day timeline: 24 hours of 30 pixels under a column per day. */
export interface CalendarTimeline {
  /** The columns, one per day. */
  readonly columns: CalendarColumn[];
  /** The timed events. */
  readonly blocks: CalendarBlock[];
  /** Whether any column has an all-day event. */
  readonly anyAllDay: boolean;
  /** Pixels from the top of the hours to now, or -1 when today is not shown. */
  readonly nowTop: number;
  /** The height of the hours, in pixels. */
  readonly height: number;
}

/** One row of the agenda: a day's heading, or an event under it. */
export interface CalendarAgendaRow {
  /** "day" or "event". */
  readonly kind: "day" | "event";
  /** The day's date, or the event's times. */
  readonly label: string;
  /** The event's title and place, or "". */
  readonly detail: string;
  /** Whether a heading is today's. */
  readonly today: boolean;
  /** The event (an event row), or null. */
  readonly chip: CalendarChip | null;
}

/** Someone invited to an event. */
export interface EventPerson {
  /** Their Mail address (a 64-hex key). */
  readonly pubkey: string;
  /** Their name. */
  readonly name: string;
  /** Their answer: "accepted", "declined" or "pending". */
  readonly rsvp: string;
}

/** The event editor's fields, as a date field and a time field show them. */
export interface EventForm {
  /** The event's id, or "" for a new one. */
  readonly id: string;
  /** Its title. */
  readonly title: string;
  /** Its place. */
  readonly location: string;
  /** Its notes (the invitees see them). */
  readonly notes: string;
  /** A note only the user sees (an event someone else organizes). */
  readonly privateNote: string;
  /** Its category's key ("work", "personal", …). */
  readonly category: string;
  /** The calendar it is in. */
  readonly calendarId: string;
  /** Its first day ("2003-06-09"). */
  readonly startDate: string;
  /** Its start time ("09:00"). */
  readonly startTime: string;
  /** Its last day. */
  readonly endDate: string;
  /** Its end time. */
  readonly endTime: string;
  /** Whether it lasts whole days. */
  readonly allDay: boolean;
  /** How it repeats: "none", "WEEKLY", "MONTHLY" or "YEARLY". */
  readonly repeat: string;
  /** Every how many weeks, months or years ("1"). */
  readonly interval: string;
  /** The weekdays a weekly event repeats on ("MO", "TU", …). */
  readonly weekdays: string[];
  /** When it stops repeating: "never", "on" (a day) or "after" (a count). */
  readonly ends: string;
  /** The last day it repeats on ("2003-09-07"). */
  readonly until: string;
  /** How many times it happens. */
  readonly count: string;
  /** Who is invited. */
  readonly people: EventPerson[];
  /** Whether it meets in a Buzz room. */
  readonly meeting: boolean;
  /** Whether buddies may see its title when they see the user is busy. */
  readonly showTitleToBuddies: boolean;
  /** The occurrence opened (a recurring event's instance start), or 0. */
  readonly occurrence: number;
}

/** An event to edit: its fields, and what the editor may change. */
export interface EventEditor {
  /** The fields. */
  readonly form: EventForm;
  /** Whether it is a new event. */
  readonly isNew: boolean;
  /** Whether someone else organizes it (only the private note and a counter-proposal can change). */
  readonly attendeeCopy: boolean;
  /** Whether it comes from a subscribed calendar and nothing can change. */
  readonly readOnly: boolean;
  /** Where a subscribed event comes from ("Subscribed from ada · as of …"), or "". */
  readonly readOnlyNote: string;
  /** Who organizes it ("Organized by Ada"), or "". */
  readonly organizer: string;
  /** Whether two desktops changed it and a version must be chosen. */
  readonly conflict: boolean;
  /** Whether it repeats. */
  readonly recurring: boolean;
  /** Whether it has a Buzz room already. */
  readonly hasRoom: boolean;
  /** "Join Room", or "Minutes" once the meeting is over. */
  readonly roomLabel: string;
  /** The calendars it can be moved to. */
  readonly calendars: CalendarInfo[];
}

/** What saving an editor needs first. */
export interface SaveCheck {
  /** Why it cannot be saved as it is, or null. */
  readonly problem: string | null;
  /** A question to confirm first (moving it out of a shared calendar), or null. */
  readonly confirm: string | null;
  /** Whether saving proposes a new time to the organizer (asked first). */
  readonly propose: boolean;
}

/** One version of an event two desktops changed at once. */
export interface EventVersion {
  /** Its file. */
  readonly path: string;
  /** Its title. */
  readonly title: string;
  /** When it starts, in words. */
  readonly when: string;
  /** Its place and the first line of its notes. */
  readonly detail: string;
  /** When it was saved, and which file it is. */
  readonly saved: string;
}

/** Someone the user can invite or share with. */
export interface CalendarPerson {
  /** Their Mail address (a 64-hex key). */
  readonly pubkey: string;
  /** Their name, or the start of their key. */
  readonly name: string;
  /** Whether they are online now. */
  readonly online: boolean;
}

/** A category an event can be in. */
export interface CalendarCategory {
  /** Its key ("work"). */
  readonly key: string;
  /** Its name ("Work"). */
  readonly label: string;
  /** Its colour. */
  readonly color: Color;
}

/** What can be done with a calendar, in the order its menu lists them. */
export interface CalendarActions {
  /** Read a subscribed calendar again. */
  readonly refresh: boolean;
  /** Stop subscribing (its copy moves to the Trash). */
  readonly unsubscribe: boolean;
  /** Share it with people, by YorePost. */
  readonly share: boolean;
  /** Copy the link that joins it. */
  readonly copyLink: boolean;
  /** Publish it to Neighbors. */
  readonly publish: boolean;
  /** Stop publishing it. */
  readonly stopPublishing: boolean;
  /** Change its colour. */
  readonly color: boolean;
  /** Rename it. */
  readonly rename: boolean;
  /** Stop sharing it (the user shares it). */
  readonly stopSharing: boolean;
  /** Leave it (someone else shares it). */
  readonly leave: boolean;
}

/** What publishing needs: file sharing on and a shared folder. */
export interface PublishState {
  /** Whether File Sharing is on. */
  readonly fileSharing: boolean;
  /** How many folders are shared. */
  readonly sharedFolders: number;
  /** The folder publishing shares when none is, as neighbors see it (`/Shared`, `/Public` on Linux). */
  readonly publicFolder: string;
  /** Whether the calendar is shared with other desktops (publishing shows their events too). */
  readonly shared: boolean;
}

/** A calendar link or file, before joining or subscribing to it. */
export interface CalendarOffer {
  /** The calendar's name, or "" when the link or file is not one. */
  readonly name: string;
  /** Who it comes from (a neighbor's name), or "". */
  readonly from: string;
  /** Why it cannot be added, or "". */
  readonly problem: string;
  /** Whether it is already in Calendar. */
  readonly already: boolean;
}

/** A stretch of a day, as fractions of the day's width (0 to 1). */
export interface CalendarSpan {
  /** Where it starts. */
  readonly from: number;
  /** Where it ends. */
  readonly to: number;
}

/** One person's row in Find a Time. */
export interface CalendarLane {
  /** Their Mail address (the user's own on the first row). */
  readonly pubkey: string;
  /** Their name. */
  readonly name: string;
  /** Whether they are online (the user always is). */
  readonly online: boolean;
  /** "Asking…", "No answer", "Doesn't share with you", "as of 2:00 PM", or "". */
  readonly state: string;
  /** When they are busy. */
  readonly busy: CalendarSpan[];
  /** Whether their answer is an old one. */
  readonly stale: boolean;
}

/** Find a Time's day: 7 AM to 9 PM for the user and everyone invited. */
export interface CalendarAvailability {
  /** The day ("Monday, Jun 9"). */
  readonly title: string;
  /** The day's 7 AM. */
  readonly start: number;
  /** The day's 9 PM. */
  readonly end: number;
  /** One row per person. */
  readonly lanes: CalendarLane[];
  /** The proposed time, as fractions of the day. */
  readonly chosen: CalendarSpan;
}

/** A time Find a Time picked. */
export interface CalendarSlot {
  /** When it starts. */
  readonly start: number;
  /** When it ends. */
  readonly end: number;
  /** What to tell the user ("Everyone is free at 2:00 PM"). */
  readonly message: string;
}

/** An event to add (the `addEvent` verb's arguments). */
export interface CalendarEventSpec {
  /** Its title. */
  readonly title: string;
  /** When it starts ("2026-06-11" or "2026-06-11T09:00", local time). */
  readonly start: string;
  /** When it ends (an hour after it starts by default). */
  readonly end?: string;
  /** Whether it lasts whole days. */
  readonly allDay?: boolean;
  /** Its place. */
  readonly location?: string;
  /** Its notes. */
  readonly notes?: string;
  /** Its category: work, personal, birthday, holiday, travel or other (personal by default). */
  readonly category?: string;
}

/** An event in a span of time (the `eventsBetween` verb's answer). */
export interface CalendarEventSummary {
  /** Its id. */
  readonly id: string;
  /** Its title. */
  readonly title: string;
  /** When it starts (ISO). */
  readonly start: string;
  /** When it ends (ISO). */
  readonly end: string;
  /** Whether it lasts whole days. */
  readonly allDay: boolean;
  /** Its place. */
  readonly location: string;
  /** Its category. */
  readonly category: string;
}

/** What changed in the calendar. */
export interface CalendarChange {
  /** "create", "update", "delete", "move", "reload", "calendar-create", "calendar-update", "subscription-refresh", … */
  readonly kind: string;
  /** The event or calendar it concerns, or "". */
  readonly id: string;
}

/** How a program opens the calendar. */
export interface CalendarOpenOptions {
  /** Closes it when aborted (its program ended). */
  readonly signal?: AbortSignal;
  /** The program opening it (the caller supplies it). */
  readonly program?: Program;
}

/**
 * Opens the desktop's calendar: its calendars, their events, invitations and free/busy.
 *
 * Every program that opens it shares one calendar. While it is open it
 * answers invitations and replies arriving by YorePost, answers buddies
 * asking when the user is free, keeps published calendars up to date,
 * reads subscribed ones again every 15 minutes, tells the desktop about
 * today's events and reminds the user of meetings. It closes when its
 * program ends. The first time a program opens it, the user is asked
 * whether it may read and change their calendar and send invitations as
 * them; a refusal is a `PERMISSION_DENIED` error. Sharing a calendar,
 * copying or joining its link, stopping sharing or leaving it asks once more,
 * as Sync does ("Pair Folders"); publishing or unpublishing one asks as
 * Sharing does ("Change Network Settings"), since it changes what the
 * desktop shows its neighbors. Every letter the calendar sends as the user
 * (invitations, updates, cancellations, answers, proposed times, share
 * cards) asks as Mail does ("Send Mail as You"), Find a Time's signed
 * requests ask as signing does ("Sign as You"), and opening an event's Buzz
 * room asks as Chat does ("Chat as You").
 *
 * @example
 * ```wren
 * import "lib/calendar" for Calendar
 * var cal = Calendar.open()
 * var id = cal.addEvent({"title": "Lunch", "start": "2003-06-09T12:00"})
 * System.print(cal.eventsBetween("2003-06-09", "2003-06-10")[0].title) //> Lunch
 * cal.close()
 * ```
 */
export async function open(options: CalendarOpenOptions = {}): Promise<CalendarBook> {
  await checkProgramMay(options.program, "calendar");
  const { desktopCalendar } = await import("./calendar/internal/desktop.ts");
  const core = await desktopCalendar();
  return bookFor(core, options.signal, options.program);
}

/**
 * The categories an event can be in, each with its colour.
 *
 * @example
 * ```wren
 * import "lib/calendar" for Calendar
 * System.print(Calendar.categories()[0].label) //> Work
 * ```
 */
export function categories(): CalendarCategory[] {
  return CATEGORIES.map((c) => ({
    key: c.key,
    label: c.label,
    color: Colors.parse(c.color) ?? Colors.accent,
  }));
}

/**
 * What a view's period is called: the month ("June 2003"), the week's span or the day.
 *
 * @example
 * ```wren
 * import "lib/calendar" for Calendar
 * System.print(Calendar.periodTitle("month", Calendar.dayOf(0)).count > 0) //> true
 * ```
 */
export function periodTitle(view: "month" | "week" | "day" | "agenda", focus: number): string {
  return views.periodTitle(view, focus);
}

/** The day `delta` periods of `view` from `focus` (a month, a week, a day; the agenda moves a week). */
export function step(
  view: "month" | "week" | "day" | "agenda",
  focus: number,
  delta: number,
): number {
  return views.stepFocus(view, focus, delta);
}

/** The local midnight of the day `ms` is in. */
export function dayOf(ms: number): number {
  return views.dayOf(ms);
}

/** The local midnight of the first of the month `ms` is in. */
export function monthOf(ms: number): number {
  return views.monthOf(ms);
}

/** The first of the month `delta` months from the month `month` is in. */
export function stepMonth(month: number, delta: number): number {
  return views.stepMonth(month, delta);
}

/** The month's name and year ("June 2003"). */
export function monthTitle(month: number): string {
  return views.monthTitle(month);
}

/** The weekdays' initials, Sunday first ("S", "M", …). */
export function weekdayInitials(): string[] {
  return views.weekdayInitials();
}

/** The weekdays' short names, Sunday first ("Sun", "Mon", …). */
export function weekdayNames(): string[] {
  return views.weekdayNames();
}

/** The time `y` pixels down a timeline column that starts at `dayStart`, on the half hour. */
export function hourAt(dayStart: number, y: number): number {
  return views.hourAt(dayStart, y);
}
