// import "lib/calendar" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record CalendarEventSpec {
  title as String
  start as String
  end as String or Null
  allDay as Bool or Null
  location as String or Null
  notes as String or Null
  category as String or Null
}

record CalendarFilter {
  hidden as List(of String)
  categories as List(of String)
}

// Calendar: read and change the user's calendars and events, invite people to
// events, and find a time everyone is free.
class Calendar {
  // Opens the desktop's calendar: its calendars, their events, invitations
  // and free/busy.
  static open() as CalendarBook

  // The categories an event can be in, each with its colour.
  static categories() as List(of CalendarCategory)

  // What a view's period is called: the month ("June 2003"), the week's span
  // or the day.
  static periodTitle(view as "month" or "week" or "day" or "agenda", focus as Num) as String

  // The day `delta` periods of `view` from `focus` (a month, a week, a day;
  // the agenda moves a week).
  static step(view as "month" or "week" or "day" or "agenda", focus as Num, delta as Num) as Num

  // The local midnight of the day `ms` is in.
  static dayOf(ms as Num) as Num

  // The local midnight of the first of the month `ms` is in.
  static monthOf(ms as Num) as Num

  // The first of the month `delta` months from the month `month` is in.
  static stepMonth(month as Num, delta as Num) as Num

  // The month's name and year ("June 2003").
  static monthTitle(month as Num) as String

  // The weekdays' initials, Sunday first ("S", "M", …).
  static weekdayInitials() as List(of String)

  // The weekdays' short names, Sunday first ("Sun", "Mon", …).
  static weekdayNames() as List(of String)

  // The time `y` pixels down a timeline column that starts at `dayStart`, on
  // the half hour.
  static hourAt(dayStart as Num, y as Num) as Num
}

// The desktop's calendar: its calendars, their events, invitations and Find a
// Time.
class CalendarBook {
  // The calendars, My Calendar first.
  calendars() as List(of CalendarInfo)

  // The six weeks of the month `focus` is in, each day with its first events;
  // `selected` is the day the views are on (0 for none).
  month(focus as Num, selected as Num, filter as CalendarFilter) as List(of CalendarWeek)

  // The week (7 columns) or the day (1) `focus` is in, with its timed and
  // all-day events.
  timeline(focus as Num, columns as Num, filter as CalendarFilter) as CalendarTimeline

  // The 90 days from `focus`: a heading for each day with events, then its
  // events.
  agenda(focus as Num, filter as CalendarFilter) as List(of CalendarAgendaRow)

  // How many events today has (each occurrence once).
  todayCount() as Num

  // The editor for event `id` (the occurrence `occurrence` of a recurring
  // one, or 0), or null when there is no such event.
  edit(id as String, occurrence as Num) as EventEditor or Null

  // The editor for a new event on `day` (9:00 to 10:00; a start time other
  // than midnight is kept), or today when it is 0.
  draft(day as Num) as EventEditor

  // The start and end the fields say, as [start, end].
  times(form as EventForm) as List(of Num)

  // `form` moved to start at `start` and end at `end` (a time Find a Time
  // picked).
  retime(form as EventForm, start as Num, end as Num) as EventForm

  // Whether saving `form` needs anything first: a problem that stops it, a
  // move to confirm, or a new time to propose.
  check(form as EventForm) as SaveCheck

  // Saves the editor's fields and returns the event's id.
  save(form as EventForm) as String

  // Deletes event `id`, telling the people invited.
  remove(id as String, occurrence as Num, series as Bool)

  // Answers an invitation the user holds: "accepted" or "declined".
  respond(id as String, status as "accepted" or "declined")

  // The versions of event `id` two desktops saved at once (each once).
  versions(id as String) as List(of EventVersion)

  // Keeps the version of event `id` in file `path` and drops the others.
  keepVersion(id as String, path as String)

  // Opens event `id`'s Buzz room (its minutes once it is over); `start` and
  // `end` are the occurrence's.
  openRoom(id as String, start as Num, end as Num)

  // The people the user can invite, online first, less those in `except`.
  people(except as List(of String)) as List(of CalendarPerson)

  // `people` with `person` invited (their answer pending), unless they are
  // there already.
  invite(people as List(of EventPerson), person as CalendarPerson) as List(of EventPerson)

  // Who may ask when the user is free: "nobody", "met" (buddies and people
  // met) or "anyone".
  availability() as String

  // Sets who may ask when the user is free.
  setAvailability(audience as "nobody" or "met" or "anyone")

  // The ids of the calendars the user hid from the views (kept across runs).
  hiddenCalendars() as List(of String)

  // Hides or shows calendar `id` in the views.
  setCalendarVisible(id as String, visible as Bool)

  // Creates a calendar of the user's own named `name`.
  createCalendar(name as String)

  // Renames calendar `id`.
  renameCalendar(id as String, name as String)

  // Changes calendar `id`'s colour.
  recolorCalendar(id as String, color as Color)

  // What can be done with calendar `id`.
  actions(id as String) as CalendarActions

  // Sends a YorePost card to each of `pubkeys` that adds calendar `id` to
  // their Calendar (everyone with it can change its events).
  share(id as String, pubkeys as List(of String))

  // The link that joins calendar `id` (sharing it first when it is not shared
  // yet).
  inviteLink(id as String) as String

  // Stops sharing calendar `id` (it stays on this desktop).
  stopSharing(id as String)

  // Leaves calendar `id`, which someone else shares; `trash` moves its folder
  // to the Trash, else it stays here.
  leave(id as String, trash as Bool)

  // What publishing calendar `id` needs, and whether it holds other people's
  // events.
  publishState(id as String) as PublishState

  // Publishes calendar `id` to Neighbors, turning on File Sharing and sharing
  // `publishState(id).publicFolder` when needed, and returns "" or why it
  // could not be.
  publish(id as String, busyOnly as Bool, notes as Bool) as String

  // Stops publishing calendar `id` (its published file moves to the Trash).
  stopPublishing(id as String)

  // Stops subscribing to calendar `id` (its copy moves to the Trash).
  unsubscribe(id as String)

  // Reads subscribed calendar `id` again from its neighbor.
  refresh(id as String)

  // What a calendar share link (`calendar:join?…`) offers.
  offerLink(url as String) as CalendarOffer

  // Joins the calendar a share link names, and returns what to tell the user
  // of it ("" when it simply shows).
  joinLink(url as String) as String

  // What subscribing to the calendar file `path` (a `.ics` under /Neighbors)
  // offers.
  offerFile(path as String) as CalendarOffer

  // Subscribes to the calendar file `path`: a read-only calendar that follows
  // the neighbor's changes.
  subscribe(path as String)

  // Find a Time's rows for `day`: the user and everyone `form` invites, with
  // when each is busy (answers asked for with `ask`).
  availabilityOn(day as Num, form as EventForm) as CalendarAvailability

  // Asks everyone `form` invites when they are free over the two weeks from
  // `day`, waiting up to 8 seconds for answers.
  ask(day as Num, form as EventForm)

  // The time `x` (0 to 1 across Find a Time's day) picks, half-hour aligned
  // and as long as `form`'s event, with who is busy then.
  pick(day as Num, x as Num, form as EventForm) as CalendarSlot

  // The next time in two weeks everyone `form` invites is free for its
  // length, or a slot with start 0 and why not.
  nextFree(form as EventForm) as CalendarSlot

  // Adds an event to My Calendar (the `addEvent` verb) and returns its id.
  addEvent(spec as CalendarEventSpec) as String

  // The events overlapping `from` to `to` (ISO dates or times), soonest first
  // (the `eventsBetween` verb).
  eventsBetween(from as String, to as String) as List(of CalendarEventSummary)

  // Lets go of the calendar (it closes by itself when its program ends).
  close()

  // Runs `handler` whenever events or calendars change.
  onChange(fn as Fn(CalendarChange))
}

// A category an event can be in.
class CalendarCategory {
  // Its key ("work").
  key as String

  // Its name ("Work").
  label as String

  // Its colour.
  color as Color
}

// One calendar, as the calendars list shows it.
class CalendarInfo {
  // Its id ("mine" for My Calendar).
  id as String

  // Its name.
  name as String

  // Its colour.
  color as Color

  // "mine", "local" (the user's own), "shared" (synced with other desktops),
  // "subscription" (read-only, from a neighbor) or "pending" (joining).
  kind as "mine" or "local" or "shared" or "subscription" or "pending"

  // A line under its name: why a subscription is out of date, "Joining…", or
  // "".
  note as String

  // What its badges say when pointed at: where it is published, where it is
  // subscribed from.
  detail as String

  // Whether its folder is syncing with another desktop now.
  syncing as Bool

  // Whether it is published to Neighbors.
  published as Bool

  // Whether its events can be changed here.
  writable as Bool
}

// A row of seven days, Sunday first.
class CalendarWeek {
  // Its days.
  days as List(of CalendarDay)
}

// The week or day timeline: 24 hours of 30 pixels under a column per day.
class CalendarTimeline {
  // The columns, one per day.
  columns as List(of CalendarColumn)

  // The timed events.
  blocks as List(of CalendarBlock)

  // Whether any column has an all-day event.
  anyAllDay as Bool

  // Pixels from the top of the hours to now, or -1 when today is not shown.
  nowTop as Num

  // The height of the hours, in pixels.
  height as Num
}

// One row of the agenda: a day's heading, or an event under it.
class CalendarAgendaRow {
  // "day" or "event".
  kind as "day" or "event"

  // The day's date, or the event's times.
  label as String

  // The event's title and place, or "".
  detail as String

  // Whether a heading is today's.
  today as Bool

  // The event (an event row), or null.
  chip as CalendarChip or Null
}

// An event to edit: its fields, and what the editor may change.
class EventEditor {
  // The fields.
  form as EventForm

  // Whether it is a new event.
  isNew as Bool

  // Whether someone else organizes it (only the private note and a
  // counter-proposal can change).
  attendeeCopy as Bool

  // Whether it comes from a subscribed calendar and nothing can change.
  readOnly as Bool

  // Where a subscribed event comes from ("Subscribed from ada · as of …"), or
  // "".
  readOnlyNote as String

  // Who organizes it ("Organized by Ada"), or "".
  organizer as String

  // Whether two desktops changed it and a version must be chosen.
  conflict as Bool

  // Whether it repeats.
  recurring as Bool

  // Whether it has a Buzz room already.
  hasRoom as Bool

  // "Join Room", or "Minutes" once the meeting is over.
  roomLabel as String

  // The calendars it can be moved to.
  calendars as List(of CalendarInfo)
}

// The event editor's fields, as a date field and a time field show them.
class EventForm {
  // The event's id, or "" for a new one.
  id as String

  // Its title.
  title as String

  // Its place.
  location as String

  // Its notes (the invitees see them).
  notes as String

  // A note only the user sees (an event someone else organizes).
  privateNote as String

  // Its category's key ("work", "personal", …).
  category as String

  // The calendar it is in.
  calendarId as String

  // Its first day ("2003-06-09").
  startDate as String

  // Its start time ("09:00").
  startTime as String

  // Its last day.
  endDate as String

  // Its end time.
  endTime as String

  // Whether it lasts whole days.
  allDay as Bool

  // How it repeats: "none", "WEEKLY", "MONTHLY" or "YEARLY".
  repeat as String

  // Every how many weeks, months or years ("1").
  interval as String

  // The weekdays a weekly event repeats on ("MO", "TU", …).
  weekdays as List(of String)

  // When it stops repeating: "never", "on" (a day) or "after" (a count).
  ends as String

  // The last day it repeats on ("2003-09-07").
  until as String

  // How many times it happens.
  count as String

  // Who is invited.
  people as List(of EventPerson)

  // Whether it meets in a Buzz room.
  meeting as Bool

  // Whether buddies may see its title when they see the user is busy.
  showTitleToBuddies as Bool

  // The occurrence opened (a recurring event's instance start), or 0.
  occurrence as Num
}

// What saving an editor needs first.
class SaveCheck {
  // Why it cannot be saved as it is, or null.
  problem as String or Null

  // A question to confirm first (moving it out of a shared calendar), or
  // null.
  confirm as String or Null

  // Whether saving proposes a new time to the organizer (asked first).
  propose as Bool
}

// One version of an event two desktops changed at once.
class EventVersion {
  // Its file.
  path as String

  // Its title.
  title as String

  // When it starts, in words.
  when as String

  // Its place and the first line of its notes.
  detail as String

  // When it was saved, and which file it is.
  saved as String
}

// Someone the user can invite or share with.
class CalendarPerson {
  // Their Mail address (a 64-hex key).
  pubkey as String

  // Their name, or the start of their key.
  name as String

  // Whether they are online now.
  online as Bool
}

// Someone invited to an event.
class EventPerson {
  // Their Mail address (a 64-hex key).
  pubkey as String

  // Their name.
  name as String

  // Their answer: "accepted", "declined" or "pending".
  rsvp as String
}

// What can be done with a calendar, in the order its menu lists them.
class CalendarActions {
  // Read a subscribed calendar again.
  refresh as Bool

  // Stop subscribing (its copy moves to the Trash).
  unsubscribe as Bool

  // Share it with people, by YorePost.
  share as Bool

  // Copy the link that joins it.
  copyLink as Bool

  // Publish it to Neighbors.
  publish as Bool

  // Stop publishing it.
  stopPublishing as Bool

  // Change its colour.
  color as Bool

  // Rename it.
  rename as Bool

  // Stop sharing it (the user shares it).
  stopSharing as Bool

  // Leave it (someone else shares it).
  leave as Bool
}

// What publishing needs: file sharing on and a shared folder.
class PublishState {
  // Whether File Sharing is on.
  fileSharing as Bool

  // How many folders are shared.
  sharedFolders as Num

  // The folder publishing shares when none is, as neighbors see it
  // (`/Shared`, `/Public` on Linux).
  publicFolder as String

  // Whether the calendar is shared with other desktops (publishing shows
  // their events too).
  shared as Bool
}

// A calendar link or file, before joining or subscribing to it.
class CalendarOffer {
  // The calendar's name, or "" when the link or file is not one.
  name as String

  // Who it comes from (a neighbor's name), or "".
  from as String

  // Why it cannot be added, or "".
  problem as String

  // Whether it is already in Calendar.
  already as Bool
}

// Find a Time's day: 7 AM to 9 PM for the user and everyone invited.
class CalendarAvailability {
  // The day ("Monday, Jun 9").
  title as String

  // The day's 7 AM.
  start as Num

  // The day's 9 PM.
  end as Num

  // One row per person.
  lanes as List(of CalendarLane)

  // The proposed time, as fractions of the day.
  chosen as CalendarSpan
}

// A time Find a Time picked.
class CalendarSlot {
  // When it starts.
  start as Num

  // When it ends.
  end as Num

  // What to tell the user ("Everyone is free at 2:00 PM").
  message as String
}

// An event in a span of time (the `eventsBetween` verb's answer).
class CalendarEventSummary {
  // Its id.
  id as String

  // Its title.
  title as String

  // When it starts (ISO).
  start as String

  // When it ends (ISO).
  end as String

  // Whether it lasts whole days.
  allDay as Bool

  // Its place.
  location as String

  // Its category.
  category as String
}

// What changed in the calendar.
class CalendarChange(of T as CalendarBook) {
  // "create", "update", "delete", "move", "reload", "calendar-create",
  // "calendar-update", "subscription-refresh", …
  kind as String

  // The event or calendar it concerns, or "".
  id as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// One day of a month grid.
class CalendarDay {
  // Its local midnight.
  start as Num

  // Its day of the month ("9").
  label as String

  // Its full date ("Mon, Jun 9, 2003").
  tooltip as String

  // Whether it belongs to the month before or after.
  outside as Bool

  // Whether it is today.
  today as Bool

  // Whether it is the day the views are on.
  focused as Bool

  // Its first three events.
  chips as List(of CalendarChip)

  // How many more events it has.
  more as Num

  // "+ 2 more", or "".
  moreLabel as String

  // The first event not shown, or null.
  firstHidden as CalendarChip or Null

  // Whether it has any event.
  busy as Bool
}

// One day's column in the week or day timeline.
class CalendarColumn {
  // Its local midnight.
  start as Num

  // Its weekday ("Mon").
  weekday as String

  // Its date ("6/9").
  date as String

  // Whether it is today.
  today as Bool

  // Its first two all-day events.
  allDay as List(of CalendarChip)

  // How many more all-day events it has.
  moreAllDay as Num
}

// A timed event's block on the timeline.
class CalendarBlock {
  // The event.
  chip as CalendarChip

  // Which column it is in, from 0.
  column as Num

  // Pixels from the top of the hours.
  top as Num

  // Its height in pixels.
  height as Num

  // Its start time ("9:00 AM").
  time as String
}

// One event (one occurrence of a recurring one) on a view.
class CalendarChip {
  // The occurrence's key: its event's id and its original start.
  key as String

  // The event's id (a recurring event's series).
  eventId as String

  // A recurring event's occurrence (its original start), or 0.
  occurrence as Num

  // What the chip says ("9:00 AM Standup").
  label as String

  // What it says when pointed at: the title, its times and its place.
  tooltip as String

  // The category's colour.
  color as Color

  // The calendar's colour when the event is in a calendar other than My
  // Calendar, else null.
  calendarColor as Color or Null

  // Whether two desktops changed it at once and a version must be chosen.
  conflict as Bool

  // When it starts.
  start as Num

  // When it ends.
  end as Num

  // Whether it lasts whole days.
  allDay as Bool
}

// One person's row in Find a Time.
class CalendarLane {
  // Their Mail address (the user's own on the first row).
  pubkey as String

  // Their name.
  name as String

  // Whether they are online (the user always is).
  online as Bool

  // "Asking…", "No answer", "Doesn't share with you", "as of 2:00 PM", or "".
  state as String

  // When they are busy.
  busy as List(of CalendarSpan)

  // Whether their answer is an old one.
  stale as Bool
}

// A stretch of a day, as fractions of the day's width (0 to 1).
class CalendarSpan {
  // Where it starts.
  from as Num

  // Where it ends.
  to as Num
}
