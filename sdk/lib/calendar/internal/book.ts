// A program's handle on the desktop's calendar (`Calendar.open`): the views
// ready to bind, the event editor's fields and what saving and deleting an
// event does (invitations, updates and cancellations included), the
// calendars' own actions, and Find a Time. The engine behind it is a
// CalendarCore (core.ts): the desktop's, or a test's in memory.

import { shownName } from "../../../std/shown-name.ts";
import type {
  CalendarActions,
  CalendarAgendaRow,
  CalendarAvailability,
  CalendarChange,
  CalendarEventSpec,
  CalendarEventSummary,
  CalendarInfo,
  CalendarLane,
  CalendarOffer,
  CalendarPerson,
  CalendarSlot,
  CalendarTimeline,
  CalendarWeek,
  EventEditor,
  EventForm,
  EventPerson,
  EventVersion,
  PublishState,
  SaveCheck,
} from "../../calendar.ts";
import { Color } from "../../../std/color.ts";
import { YoreError } from "../../../std/errors.ts";
import type { Program } from "../../../system/program/internal/program.ts";
import { checkProgramMay } from "../../../system/scripting/internal/permissions.ts";
import { mustBeTurnedOnByUser } from "../../../system/sharing/internal/letting-in.ts";
import { parseConflictName } from "./conflicts.ts";
import { serializeEvent } from "./calendars.ts";
import type { CalendarCore, CoreFolder } from "./core.ts";
import { collectForm, formFor, formTimes, type FormValue } from "./form.ts";
import {
  busyBlocks,
  laneRects,
  nextCommonFree,
  allAnswered,
  type Block,
} from "./free-busy-protocol.ts";
import type { Answer } from "./free-busy.ts";
import { sharedContentChanged } from "./invite-protocol.ts";
import { meetingPhase, newPassword, roomNameFor, type BuzzMeeting } from "./meeting.ts";
import type { CalendarEventRecord } from "./store.ts";
import { addDays, startOfDay, toDateInput, toTimeInput } from "./date.ts";
import { agenda, monthWeeks, timeline } from "./views.ts";

/** Which events the views show: the calendars not hidden, the categories shown. */
export interface CalendarFilter {
  /** The ids of the calendars hidden. */
  readonly hidden: string[];
  /** The keys of the categories shown. */
  readonly categories: string[];
}

const HALF_HOUR = 30 * 60_000;

let makeBook: (core: CalendarCore, signal?: AbortSignal, program?: Program) => CalendarBook;

/** Makes a handle on `core` for `program`; it releases the core once, when it
 *  closes. Changing what this desktop shares or syncs asks `program` the same
 *  questions the Sharing and Sync services ask (`network`, `sync`); a program
 *  that ships with the desktop, or none (the desktop's own code), is not asked. */
export function bookFor(core: CalendarCore, signal?: AbortSignal, program?: Program): CalendarBook {
  return makeBook(core, signal, program);
}

function infoOf(
  folder: CoreFolder,
  published: { path: string; shared: boolean } | null,
  text: CalendarCore["text"],
): CalendarInfo {
  const sub = folder.subscription;
  const asOf = sub ? text.dateTimeText(sub.fetchedAt) : "";
  const kind: CalendarInfo["kind"] =
    folder.id === "mine"
      ? "mine"
      : folder.pending
        ? "pending"
        : sub
          ? "subscription"
          : folder.share
            ? "shared"
            : "local";
  const details: string[] = [];
  if (published)
    details.push(
      `Published to Neighbors (${published.path})${published.shared ? "" : " (not shared)"}`,
    );
  if (sub)
    details.push(
      sub.error ? `${sub.error} · as of ${asOf}` : `Subscribed from ${sub.host} · as of ${asOf}`,
    );
  return {
    id: folder.id,
    name: folder.name,
    color: Color.parse(folder.color) ?? Color.share,
    kind,
    note: folder.pending
      ? "Joining…"
      : sub?.error
        ? `Can't reach ${sub.host} · as of ${new Date(sub.fetchedAt).toLocaleDateString()}`
        : "",
    detail: details.join("\n"),
    syncing: folder.syncing,
    published: !!published,
    writable: !folder.pending && !sub,
  };
}

/**
 * The desktop's calendar: its calendars, their events, invitations and Find a Time.
 *
 * The views come ready to bind: `month` gives a month's six weeks, each day
 * with its first events; `timeline` a week's or a day's columns and timed
 * blocks; `agenda` the days ahead. `edit` and `draft` give the event
 * editor's fields, and `save` writes them back, sending invitations,
 * updates and cancellations as the event's people change. `onChange` says
 * when anything changed.
 *
 * @example
 * ```wren
 * import "lib/calendar" for Calendar
 * var cal = Calendar.open()
 * var editor = cal.draft(0)
 * System.print(editor.isNew) //> true
 * cal.close()
 * ```
 */
export class CalendarBook {
  static {
    makeBook = (core, signal, program) => new CalendarBook(core, signal, program);
  }

  readonly #core: CalendarCore;
  readonly #program: Program | undefined;
  readonly #off = new Set<() => void>();
  #closed = false;
  #answers: Record<string, Answer> = {};

  private constructor(core: CalendarCore, signal?: AbortSignal, program?: Program) {
    this.#core = core;
    this.#program = program;
    if (signal?.aborted) this.close();
    else
      signal?.addEventListener(
        "abort",
        () => {
          this.close();
        },
        { once: true },
      );
  }

  #shown(filter: CalendarFilter): CalendarEventRecord[] {
    const hidden = new Set(filter.hidden);
    const shown = new Set(filter.categories);
    return this.#core
      .events()
      .filter(
        (event) => !hidden.has(event.calendarId || "mine") && shown.has(event.category || "other"),
      );
  }

  /** The calendars, named as they are shown: whoever shares one can write its
   *  name. What is stored keeps the name as it was written. */
  #folders(): CoreFolder[] {
    return this.#core
      .folders()
      .map((folder) => ({ ...folder, name: shownName(folder.name, 200) || "Calendar" }));
  }

  /** The calendars, My Calendar first. */
  calendars(): CalendarInfo[] {
    return this.#folders().map((folder) =>
      infoOf(folder, this.#core.published(folder.id), this.#core.text),
    );
  }

  /** The six weeks of the month `focus` is in, each day with its first events; `selected` is the day the views are on (0 for none). */
  month(focus: number, selected: number, filter: CalendarFilter): CalendarWeek[] {
    return monthWeeks(this.#shown(filter), focus, this.#core.now(), selected);
  }

  /** The week (7 columns) or the day (1) `focus` is in, with its timed and all-day events. */
  timeline(focus: number, columns: number, filter: CalendarFilter): CalendarTimeline {
    return timeline(this.#shown(filter), focus, columns === 7 ? 7 : 1, this.#core.now());
  }

  /** The 90 days from `focus`: a heading for each day with events, then its events. */
  agenda(focus: number, filter: CalendarFilter): CalendarAgendaRow[] {
    return agenda(this.#shown(filter), focus, this.#core.now());
  }

  /** How many events today has (each occurrence once). */
  todayCount(): number {
    const now = this.#core.now();
    const today = startOfDay(new Date(now)).getTime();
    for (const week of monthWeeks(this.#core.events(), today, now))
      for (const day of week.days) if (day.start === today) return day.chips.length + day.more;
    return 0;
  }

  async #editorFor(event: CalendarEventRecord | null, form: FormValue): Promise<EventEditor> {
    const me = await this.#core.me();
    const folders = this.#folders();
    const readOnly = !!event?.readOnly;
    const attendeeCopy = !!event?.organizer && event.organizer !== me.pubkey;
    const home = folders.find((f) => f.id === (event?.calendarId || "mine"));
    const sub = home?.subscription;
    const now = this.#core.now();
    return {
      form: { ...form, weekdays: [...form.weekdays], people: [...form.people] },
      isNew: !event,
      attendeeCopy,
      readOnly,
      readOnlyNote:
        readOnly && sub
          ? `${home.name} · subscribed from ${sub.host} · as of ${this.#core.text.dateTimeText(sub.fetchedAt)}`
          : "",
      organizer: attendeeCopy ? `Organized by ${event.organizerName || "(unknown)"}` : "",
      conflict: !!event?.conflict,
      recurring: !!event?.recur,
      hasRoom: !!event?.meeting?.password,
      roomLabel: event && meetingPhase(event, now) === "over" ? "Minutes" : "Join Room",
      calendars: folders
        .filter((f) => !f.pending && (readOnly || !f.subscription))
        .map((f) => infoOf(f, null, this.#core.text)),
    };
  }

  /** The editor for event `id` (the occurrence `occurrence` of a recurring one, or 0), or null when there is no such event. */
  async edit(id: string, occurrence: number): Promise<EventEditor | null> {
    const event = this.#core.event(id);
    if (!event) return null;
    const form = formFor(event, 0, this.#core.now(), occurrence);
    if (occurrence && event.recur) {
      // The editor shows the series; the occurrence opened is what Delete asks about.
    }
    return this.#editorFor(event, form);
  }

  /** The editor for a new event on `day` (9:00 to 10:00; a start time other than midnight is kept), or today when it is 0. */
  async draft(day: number): Promise<EventEditor> {
    return this.#editorFor(null, formFor(null, day, this.#core.now()));
  }

  /** The start and end the fields say, as [start, end]. */
  times(form: EventForm): number[] {
    const { dtStart, dtEnd } = formTimes(form, this.#core.now());
    return [dtStart, dtEnd];
  }

  /** `form` moved to start at `start` and end at `end` (a time Find a Time picked). */
  retime(form: EventForm, start: number, end: number): EventForm {
    return {
      ...form,
      weekdays: [...form.weekdays],
      people: [...form.people],
      allDay: false,
      startDate: toDateInput(new Date(start)),
      startTime: toTimeInput(new Date(start)),
      endDate: toDateInput(new Date(end)),
      endTime: toTimeInput(new Date(end)),
    };
  }

  /** Whether saving `form` needs anything first: a problem that stops it, a move to confirm, or a new time to propose. */
  async check(form: EventForm): Promise<SaveCheck> {
    const latest = form.id ? this.#core.event(form.id) : null;
    const me = await this.#core.me();
    if (latest?.organizer && latest.organizer !== me.pubkey) {
      const { dtStart, dtEnd } = formTimes(form, latest.dtStart);
      return {
        problem: null,
        confirm: null,
        propose: dtStart !== latest.dtStart || dtEnd !== latest.dtEnd,
      };
    }
    const destination = form.calendarId || "mine";
    if (latest && destination !== (latest.calendarId || "mine")) {
      if (latest.conflict)
        return {
          problem: "Choose a version of this event first.",
          confirm: null,
          propose: false,
        };
      if (latest.attendees?.length)
        return {
          problem: "Events with invitees stay in My Calendar.",
          confirm: null,
          propose: false,
        };
      if (latest.calendarId !== "mine") {
        const folders = this.#folders();
        const source =
          folders.find((f) => f.id === latest.calendarId)?.name || "the shared calendar";
        const target = folders.find((f) => f.id === destination)?.name || "My Calendar";
        return {
          problem: null,
          confirm: `Move “${latest.title || "(untitled)"}” to ${target}? It leaves ${source} for everyone.`,
          propose: false,
        };
      }
    }
    return { problem: null, confirm: null, propose: false };
  }

  /**
   * Saves the editor's fields and returns the event's id.
   *
   * A new event is created in the form's calendar. In My Calendar, people
   * newly added are sent an invitation, people removed a cancellation, and
   * everyone else an update when what they see changed. For an event
   * someone else organizes, only the private note is kept, and a changed
   * time is proposed to the organizer instead.
   */
  async save(form: EventForm): Promise<string> {
    const core = this.#core;
    const parent = form.id ? core.event(form.id) : null;
    if (parent?.readOnly) throw new YoreError("A subscribed event cannot be changed.", "READ_ONLY");
    const me = await core.me();
    if (parent?.organizer && parent.organizer !== me.pubkey) {
      const { dtStart, dtEnd } = formTimes(form, parent.dtStart);
      if (dtStart !== parent.dtStart || dtEnd !== parent.dtEnd) {
        // A proposal is a letter to the organizer, signed as the user.
        await checkProgramMay(this.#program, "mail");
        await core.sendCounter(parent, dtStart, dtEnd);
      }
      await core.update(parent.id, {
        privateNote: form.privateNote,
        showTitleToBuddies: form.showTitleToBuddies,
      });
      return parent.id;
    }
    // Invitations, updates and cancellations are letters signed as the
    // user: ask before anything is written, so a refusal changes nothing.
    if ((form.calendarId || "mine") === "mine" && (form.people.length || parent?.attendees?.length))
      await checkProgramMay(this.#program, "mail");
    const data = collectForm(form, parent, core.now());
    const destination = data.calendarId;
    delete (data as { calendarId?: string }).calendarId;
    if (parent) {
      data.attendees = (data.attendees ?? []).map((attendee) => {
        const current = parent.attendees?.find((a) => a.pubkey === attendee.pubkey);
        return current ? { ...attendee, rsvp: current.rsvp } : attendee;
      });
    }
    const wantsRoom = destination === "mine" && form.meeting && !!data.attendees?.length;
    if (wantsRoom) {
      const id = parent?.id || core.newId();
      data.id = id;
      data.meeting = parent?.meeting?.password
        ? parent.meeting
        : ({
            kind: "buzz-room",
            room: roomNameFor(id),
            password: newPassword(core.randomBytes(16)),
          } satisfies BuzzMeeting);
    } else data.meeting = null;
    const saved = parent
      ? await core.update(parent.id, data)
      : await core.create(data, destination);
    if (!saved) throw new TypeError("The calendar event was removed while it was saved");
    if (parent && destination !== (parent.calendarId || "mine"))
      await core.move(parent.id, destination);
    const before = new Set((parent?.attendees ?? []).map((a) => a.pubkey));
    const invites =
      destination === "mine"
        ? form.people
            .filter((p) => !before.has(p.pubkey))
            .map((p) => ({ pubkey: p.pubkey, name: p.name }))
        : [];
    if (invites.length) await core.sendInvite(saved, invites);
    if (parent && destination === "mine") {
      const remaining = new Set((saved.attendees ?? []).map((a) => a.pubkey));
      const removed = (parent.attendees ?? []).filter(
        (a) => !remaining.has(a.pubkey) && a.rsvp !== "declined",
      );
      if (removed.length) await core.sendCancelTo(parent, removed, saved.sequence ?? 0);
      if (sharedContentChanged(parent, saved))
        await core.sendUpdate(
          saved,
          invites.map((a) => a.pubkey),
          parent,
        );
    }
    return saved.id;
  }

  /**
   * Deletes event `id`, telling the people invited.
   *
   * For a recurring event, `occurrence` (an instance's original start) with
   * `series` false deletes only that occurrence; otherwise the whole event
   * goes.
   */
  async remove(id: string, occurrence: number, series: boolean): Promise<void> {
    const core = this.#core;
    const parent = core.event(id);
    if (!parent) return;
    if (parent.readOnly) throw new YoreError("A subscribed event cannot be deleted.", "READ_ONLY");
    // Telling the people invited is a letter signed as the user.
    if (parent.attendees?.length) await checkProgramMay(this.#program, "mail");
    if (parent.recur && occurrence && !series) {
      const exdates = Array.isArray(parent.exdates) ? [...parent.exdates] : [];
      if (!exdates.includes(occurrence)) exdates.push(occurrence);
      const updated = await core.update(parent.id, { exdates });
      if (!updated)
        throw new TypeError("The recurring event was removed while its exception was saved");
      if ((updated.sequence ?? 0) > (parent.sequence ?? 0))
        await core.sendUpdate(updated, [], parent);
      return;
    }
    await core.sendCancel(parent);
    await core.remove(parent.id);
  }

  /** Answers an invitation the user holds: "accepted" or "declined". */
  async respond(id: string, status: "accepted" | "declined"): Promise<void> {
    const event = this.#core.event(id);
    if (!event) return;
    // The answer is a letter to the organizer, signed as the user.
    await checkProgramMay(this.#program, "mail");
    await this.#core.respond(event, status);
  }

  /** The versions of event `id` two desktops saved at once (each once). */
  versions(id: string): EventVersion[] {
    const versions = this.#core.event(id)?.conflict?.versions ?? [];
    const seen = new Set<string>();
    const out: EventVersion[] = [];
    for (const version of versions) {
      const text = serializeEvent(version.event);
      if (seen.has(text)) continue;
      seen.add(text);
      const name = parseConflictName(version.path.split("/").pop() || "");
      const when = new Date(version.event.updatedAt ?? version.event.createdAt ?? 0);
      const firstNote = version.event.notes?.split("\n")[0] ?? "";
      out.push({
        path: version.path,
        title: version.event.title || "(untitled)",
        when: this.#core.text.dateTimeText(version.event.dtStart),
        detail: [version.event.location ?? "", firstNote].filter(Boolean).join("\n"),
        saved: `Saved ${this.#core.text.dateTimeText(when.getTime())} · ${name ? "Saved version" : "Original file"}`,
      });
    }
    return out;
  }

  /** Keeps the version of event `id` in file `path` and drops the others. */
  async keepVersion(id: string, path: string): Promise<void> {
    await this.#core.resolveConflict(id, path);
  }

  /** Opens event `id`'s Buzz room (its minutes once it is over); `start` and `end` are the occurrence's. */
  async openRoom(id: string, start: number, end: number): Promise<void> {
    const event = this.#core.event(id);
    if (!event?.meeting?.password) return;
    // Buzz joins the room as the user.
    await checkProgramMay(this.#program, "chat");
    await this.#core.openRoom(event, start || event.dtStart, end || event.dtEnd);
  }

  /** The people the user can invite, online first, less those in `except`. */
  async people(except: string[]): Promise<CalendarPerson[]> {
    const skip = new Set(except);
    return (await this.#core.people())
      .filter((person) => !skip.has(person.pubkey))
      .map((person) => ({
        pubkey: person.pubkey,
        name: person.name || `${person.pubkey.slice(0, 12)}…`,
        online: person.online,
      }));
  }

  /**
   * `people` with `person` invited (their answer pending), unless they are
   * there already.
   */
  invite(people: EventPerson[], person: CalendarPerson): EventPerson[] {
    if (people.some((p) => p.pubkey === person.pubkey)) return people;
    return [...people, { pubkey: person.pubkey, name: person.name, rsvp: "pending" }];
  }

  /** Who may ask when the user is free: "nobody", "met" (buddies and people met) or "anyone". */
  availability(): string {
    return this.#core.audience();
  }

  /** Sets who may ask when the user is free. */
  setAvailability(audience: "nobody" | "met" | "anyone"): void {
    this.#core.setAudience(audience);
  }

  /** The ids of the calendars the user hid from the views (kept across runs). */
  hiddenCalendars(): string[] {
    return this.#core.hidden();
  }

  /** Hides or shows calendar `id` in the views. */
  setCalendarVisible(id: string, visible: boolean): void {
    const hidden = new Set(this.#core.hidden());
    if (visible) hidden.delete(id);
    else hidden.add(id);
    this.#core.setHidden([...hidden]);
  }

  /** Creates a calendar of the user's own named `name`. */
  async createCalendar(name: string): Promise<void> {
    const clean = name.trim();
    if (!clean) return;
    await this.#core.createCalendar(clean, "share");
  }

  /** Renames calendar `id`. */
  async renameCalendar(id: string, name: string): Promise<void> {
    const clean = name.trim();
    // The shown name given back unchanged is no new name.
    if (!clean || this.#folders().find((f) => f.id === id)?.name === clean) return;
    await this.#core.setCalendarInfo(id, { name: clean });
  }

  /** Changes calendar `id`'s colour. */
  async recolorCalendar(id: string, color: Color): Promise<void> {
    await this.#core.setCalendarInfo(id, { color: color.toString() });
  }

  /** What can be done with calendar `id`. */
  actions(id: string): CalendarActions {
    const folder = this.#folders().find((f) => f.id === id);
    const none: CalendarActions = {
      refresh: false,
      unsubscribe: false,
      share: false,
      copyLink: false,
      publish: false,
      stopPublishing: false,
      color: false,
      rename: false,
      stopSharing: false,
      leave: false,
    };
    if (!folder) return none;
    if (folder.pending) return { ...none, copyLink: !!folder.share, leave: !!folder.share };
    if (folder.subscription) return { ...none, refresh: true, unsubscribe: true };
    const mine = folder.id === "mine";
    const published = !!this.#core.published(id);
    return {
      ...none,
      share: !mine,
      copyLink: !mine,
      publish: !published,
      stopPublishing: published,
      color: !mine,
      rename: !mine,
      stopSharing: !!folder.share?.owner,
      leave: !!folder.share && !folder.share.owner,
    };
  }

  /** Sends a YorePost card to each of `pubkeys` that adds calendar `id` to their Calendar (everyone with it can change its events). */
  async share(id: string, pubkeys: string[]): Promise<void> {
    const keys = [...new Set(pubkeys.map((key) => key.trim().toLowerCase()))];
    for (const key of keys)
      if (!/^[a-f0-9]{64}$/.test(key))
        throw new YoreError("A Mail address has 64 hex digits.", "BAD_ARGS");
    if (!keys.length) return;
    // A share link is the calendar's key: making one pairs the folder. Each
    // card is a YorePost letter signed as the user.
    await checkProgramMay(this.#program, "sync");
    await checkProgramMay(this.#program, "mail");
    await this.#core.shareWith(id, keys);
  }

  /** The link that joins calendar `id` (sharing it first when it is not shared yet). */
  async inviteLink(id: string): Promise<string> {
    await checkProgramMay(this.#program, "sync");
    return this.#core.inviteLink(id);
  }

  /** Stops sharing calendar `id` (it stays on this desktop). */
  async stopSharing(id: string): Promise<void> {
    await checkProgramMay(this.#program, "sync");
    await this.#core.stopSharing(id);
  }

  /** Leaves calendar `id`, which someone else shares; `trash` moves its folder to the Trash, else it stays here. */
  async leave(id: string, trash: boolean): Promise<void> {
    await checkProgramMay(this.#program, "sync");
    await this.#core.leave(id, trash);
  }

  /** What publishing calendar `id` needs, and whether it holds other people's events. */
  publishState(id: string): PublishState {
    const state = this.#core.publishState();
    const folder = this.#folders().find((f) => f.id === id);
    return { ...state, shared: !!folder?.share };
  }

  /**
   * Publishes calendar `id` to Neighbors, turning on File Sharing and sharing `publishState(id).publicFolder` when needed, and returns "" or why it could not be.
   *
   * `busyOnly` publishes only when the user is busy; `notes` includes the
   * events' notes. A program that did not come with Yore cannot turn File
   * Sharing on: publishing is an error while it is off.
   */
  async publish(id: string, busyOnly: boolean, notes: boolean): Promise<string> {
    // Publishing may turn on File Sharing and share a folder.
    if (!this.#core.publishState().fileSharing) mustBeTurnedOnByUser(this.#program, "file sharing");
    await checkProgramMay(this.#program, "network");
    return this.#core.publish(id, busyOnly, notes);
  }

  /** Stops publishing calendar `id` (its published file moves to the Trash). */
  async stopPublishing(id: string): Promise<void> {
    // It changes what this desktop shows its neighbors, as publishing does.
    await checkProgramMay(this.#program, "network");
    await this.#core.stopPublishing(id);
  }

  /** Stops subscribing to calendar `id` (its copy moves to the Trash). */
  async unsubscribe(id: string): Promise<void> {
    await this.#core.unsubscribe(id);
  }

  /** Reads subscribed calendar `id` again from its neighbor. */
  async refresh(id: string): Promise<void> {
    await this.#core.refresh(id);
  }

  /** What a calendar share link (`calendar:join?…`) offers. */
  offerLink(url: string): CalendarOffer {
    const offer = this.#core.offerLink(url);
    return { name: shownName(offer.name), from: "", problem: offer.problem, already: false };
  }

  /** Joins the calendar a share link names, and returns what to tell the user of it ("" when it simply shows). */
  async joinLink(url: string): Promise<string> {
    await checkProgramMay(this.#program, "sync");
    return this.#core.joinLink(url);
  }

  /** What subscribing to the calendar file `path` (a `.ics` under /Neighbors) offers. */
  async offerFile(path: string): Promise<CalendarOffer> {
    return this.#core.offerFile(path);
  }

  /** Subscribes to the calendar file `path`: a read-only calendar that follows the neighbor's changes. */
  async subscribe(path: string): Promise<void> {
    await this.#core.subscribe(path);
  }

  #lanes(day: number, form: EventForm, me: { pubkey: string; name: string }): CalendarAvailability {
    const d = new Date(day);
    const from = new Date(d);
    from.setHours(7, 0, 0, 0);
    const to = new Date(d);
    to.setHours(21, 0, 0, 0);
    const start = from.getTime();
    const end = to.getTime();
    const { dtStart, dtEnd } = formTimes(form, this.#core.now());
    const duration = Math.max(HALF_HOUR, dtEnd - dtStart);
    const span = (blocks: Block[]) =>
      laneRects(blocks, start, end).map(([a, b]) => ({ from: a, to: b }));
    const lanes: CalendarLane[] = [
      {
        pubkey: me.pubkey,
        name: me.name || "Me",
        online: true,
        state: "",
        busy: span(busyBlocks(this.#core.ownEvents(), start, end)),
        stale: false,
      },
    ];
    for (const person of form.people) {
      if (person.pubkey === me.pubkey) continue;
      const latest = this.#answers[person.pubkey];
      const answer =
        latest?.status === "no-answer"
          ? (this.#core.cachedAnswer(person.pubkey, start, end) ?? latest)
          : (latest ?? this.#core.cachedAnswer(person.pubkey, start, end));
      lanes.push({
        pubkey: person.pubkey,
        name: person.name || person.pubkey.slice(0, 9),
        online: false,
        state:
          answer?.status === "cached"
            ? `as of ${this.#core.text.timeText(answer.fetchedAt ?? 0)}`
            : answer?.status === "refused"
              ? "Doesn't share with you"
              : answer?.status === "no-answer"
                ? (answer.why ?? "No answer")
                : !answer
                  ? "Asking…"
                  : "",
        busy: span(answer?.busy ?? []),
        stale: answer?.status === "cached",
      });
    }
    const a = Math.max(start, dtStart);
    const b = Math.min(end, dtStart + duration);
    return {
      title: d.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" }),
      start,
      end,
      lanes,
      chosen:
        b > a
          ? { from: (a - start) / (end - start), to: (b - start) / (end - start) }
          : { from: 0, to: 0 },
    };
  }

  /** Find a Time's rows for `day`: the user and everyone `form` invites, with when each is busy (answers asked for with `ask`). */
  async availabilityOn(day: number, form: EventForm): Promise<CalendarAvailability> {
    return this.#lanes(startOfDay(new Date(day)).getTime(), form, await this.#core.me());
  }

  /** Asks everyone `form` invites when they are free over the two weeks from `day`, waiting up to 8 seconds for answers. */
  async ask(day: number, form: EventForm): Promise<void> {
    const start = startOfDay(new Date(day));
    start.setHours(7, 0, 0, 0);
    const me = await this.#core.me();
    const keys = form.people.map((p) => p.pubkey).filter((key) => key !== me.pubkey);
    this.#answers = {};
    if (!keys.length) return;
    // Each request goes out signed as the user.
    await checkProgramMay(this.#program, "sign");
    this.#answers = await this.#core.ask(keys, start.getTime(), addDays(start, 14).getTime());
  }

  /** The time `x` (0 to 1 across Find a Time's day) picks, half-hour aligned and as long as `form`'s event, with who is busy then. */
  async pick(day: number, x: number, form: EventForm): Promise<CalendarSlot> {
    const view = this.#lanes(startOfDay(new Date(day)).getTime(), form, await this.#core.me());
    const { dtStart, dtEnd } = formTimes(form, this.#core.now());
    const duration = Math.max(HALF_HOUR, dtEnd - dtStart);
    const at =
      Math.round((view.start + Math.max(0, Math.min(1, x)) * (view.end - view.start)) / HALF_HOUR) *
      HALF_HOUR;
    const f = (at - view.start) / (view.end - view.start);
    const g = (at + duration - view.start) / (view.end - view.start);
    const busy = view.lanes.filter((lane) => lane.busy.some((s) => s.from < g && s.to > f));
    return {
      start: at,
      end: at + duration,
      message: busy.length
        ? `${busy.map((l) => l.name).join(", ")} ${busy.length === 1 ? "is" : "are"} busy then`
        : `Selected ${this.#core.text.timeText(at)}`,
    };
  }

  /** The next time in two weeks everyone `form` invites is free for its length, or a slot with start 0 and why not. */
  async nextFree(form: EventForm): Promise<CalendarSlot> {
    const core = this.#core;
    const { dtStart, dtEnd } = formTimes(form, core.now());
    const from = Math.max(core.now(), dtStart);
    const base = startOfDay(new Date(from)).getTime();
    const end = addDays(new Date(base), 14).getTime();
    const me = await core.me();
    const keys = form.people.map((p) => p.pubkey).filter((key) => key !== me.pubkey);
    const answers = await core.ask(keys, base, end);
    this.#answers = answers;
    if (!allAnswered(Object.values(answers)))
      return { start: 0, end: 0, message: "Some people haven't shared availability yet" };
    const duration = Math.max(HALF_HOUR, dtEnd - dtStart);
    const blocks = [
      busyBlocks(core.ownEvents(), base, end),
      ...Object.values(answers).map((a) => a.busy),
    ];
    const next = nextCommonFree(blocks, from, duration);
    if (next === null)
      return { start: 0, end: 0, message: "No common free time in the next 14 days" };
    return {
      start: next,
      end: next + duration,
      message: `Everyone is free at ${this.#core.text.timeText(next)}`,
    };
  }

  /** Adds an event to My Calendar (the `addEvent` verb) and returns its id. */
  async addEvent(spec: CalendarEventSpec): Promise<string> {
    const dtStart = parseWhen(spec.start, "start");
    const dtEnd = spec.end != null ? parseWhen(spec.end, "end") : dtStart + 60 * 60_000;
    const event = await this.#core.create(
      {
        title: spec.title,
        location: spec.location || "",
        notes: spec.notes || "",
        category: spec.category || "personal",
        allDay: !!spec.allDay,
        dtStart,
        dtEnd,
        recur: null,
        exdates: [],
        overrides: {},
      },
      "mine",
    );
    if (!event)
      throw new TypeError("The new calendar event was removed before its ID could be returned");
    return event.id;
  }

  /** The events overlapping `from` to `to` (ISO dates or times), soonest first (the `eventsBetween` verb). */
  eventsBetween(from: string, to: string): CalendarEventSummary[] {
    const start = parseWhen(from, "from");
    const end = parseWhen(to, "to");
    const iso = (ms: number) => new Date(ms).toISOString();
    const endOf = (e: { dtStart: number; dtEnd?: number }) => e.dtEnd ?? e.dtStart;
    return this.#core
      .events()
      .filter((e) => e.dtStart < end && endOf(e) > start)
      .sort((a, b) => a.dtStart - b.dtStart)
      .map((e) => ({
        id: e.id,
        title: e.title || "",
        start: iso(e.dtStart),
        end: iso(endOf(e)),
        allDay: !!e.allDay,
        location: e.location || "",
        category: e.category || "other",
      }));
  }

  /** Runs `handler` whenever events or calendars change. */
  onChange(handler: (change: CalendarChange) => void): void {
    if (this.#closed) return;
    this.#off.add(
      this.#core.onChange((kind, id) => {
        handler({ kind, id });
      }),
    );
  }

  /** Lets go of the calendar (it closes by itself when its program ends). */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const off of this.#off) off();
    this.#off.clear();
    this.#core.release();
  }
}

/** An ISO date or time (or epoch milliseconds) as epoch milliseconds; a BAD_ARGS error names `name` when it is neither. */
function parseWhen(value: unknown, name: string): number {
  // A bare date is that day's local midnight (Date.parse alone reads it as UTC,
  // which put an all-day event on the day before west of Greenwich).
  const text = String(value);
  const ms =
    typeof value === "number"
      ? value
      : Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00` : text);
  if (!Number.isFinite(ms))
    throw new YoreError(`"${name}" must be an ISO date/datetime string`, "BAD_ARGS");
  return ms;
}
