# Calendar

Keep track of events and reminders, in month, week, day, or agenda views.

## Views

- Switch between **Month**, **Week**, **Day**, and **Agenda** with the
  view buttons in the toolbar.
- The mini-month in the sidebar jumps you to any date; the **today**
  button returns to the current day.

## Events

- Click **New event** (the plus button), or click a day or time slot, to
  create an event.
- An event has a title, start and end time (end defaults to one hour after
  the start), an optional all-day flag, location, and notes.
- Each event has a **category** — work, personal, birthday, holiday,
  travel, or other — and the **Categories** list in the sidebar lets you
  show or hide them.
- Click an existing event to edit or delete it.

## Reminders

- Events can remind you ahead of time so you don't miss them.

## Scripting

Calendar can be driven from scripts — see the
[Scripting Reference](help://scripting-ref) for its `addEvent` and
`eventsBetween` verbs.

## Invitations over YorePost

- Add invitees to an event to send each person an invitation through YorePost.
  Online buddies appear first in the picker; people known from Mail follow.
- Accept or decline an invitation in Mail. The organizer sees each person's
  response beside their name: a check for accepted, a close icon for declined,
  and a clock for pending.
- Changes to an invited event reach attendees as update cards. Cancelling the
  series removes accepted copies from their calendars. Deleting one occurrence
  sends an update to the series.
- An attendee's copy says who organized it. The organizer's title, location,
  recurrence and shared notes are read-only. You can keep a **Private note**
  that stays on your desktop, change your RSVP, or adjust the time and save to
  offer a **Propose new time** message. The organizer can accept or decline that
  proposal in Mail. Accepting sends the changed time to all attendees.
- Mail cards remain visible even if the related event has since been deleted.

## Shared calendars

- **My Calendar** stays private under `/Home/Library/Calendar`. Create another
  calendar with the plus beside **Calendars**. Its folder is visible in Filer
  under `/Home/Library/Calendar/<Name>`; its event files are the calendar.
- Right-click a calendar to share it through YorePost, copy its invite link,
  change its color or name, or stop sharing. A recipient opens the YorePost
  card and chooses **Add to Calendar**. The folder then syncs over YoreNet,
  including changes made while either desktop was offline.
- Everyone with the calendar can add, edit, and remove its events. Shared
  calendars have no individual invitees. An event with invitees stays in
  My Calendar. Moving an event out of a shared calendar removes it from that
  calendar on everyone else's desktop.
- A share link is the calendar's key. Anyone who gets it can read and write
  the calendar; there is no way to revoke one person's access except by
  making a new calendar. YorePost carries the link and is signed but not
  encrypted, so anyone who intercepts the link can join.
- If two desktops edit the same event while apart, Calendar shows one event
  with a warning badge. Open it and choose **Changed on two desktops —
  Choose…**, then **Keep This One** for the version to keep. The other file
  is deleted and that choice syncs to the group.
- Uncheck a calendar in the sidebar to hide it only on this desktop. Leaving
  a shared calendar stops sync here; you can keep its files as a local
  calendar or move its folder to Trash.
