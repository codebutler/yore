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

## Finding a time

- In an event you organize, choose **Find a Time…** beside the time fields. Each person's lane shows busy blocks for the day. Click a place on the strip to move the event, or choose **Next time everyone's free**. Save in the editor when you're ready.
- Calendar shares merged, rounded busy blocks only. Event titles, locations, categories, and notes are never sent in an availability answer. All-day events do not block time.
- **Share My Availability** in Calendar's title menu controls who gets answers: **Nobody**, **My Buddies and People I've Met** (the default), or **Anyone**. Blocked Buzz buddies get a signed refusal. Choosing Nobody leaves the Calendar room while idle; opening Find a Time can join briefly to ask and leaves again when the requests finish.
- To answer while Calendar runs, your desktop announces that it runs Calendar in a YoreNet room. This exposes the same kind of app presence as the Buzz lobby. Opening Find a Time may connect YoreNet to ask; simply opening Calendar does not connect it for this feature.
- A person's last answer stays cached on this desktop for up to 30 days. If they are offline, the lighter lane says **as of** followed by when that answer was fetched.
