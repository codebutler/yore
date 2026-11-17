# Calendar

Keep track of events and reminders, in month, week, day, or agenda views.

## Views

- Switch between **Month**, **Week**, **Day**, and **Agenda** with the
  view buttons in the toolbar.
- The mini-month in the sidebar jumps you to any date; the **today**
  button returns to the current day.

## Publish to Neighbors

- Right-click a calendar in the Calendars list, including My Calendar, and choose
  **Publish to Neighbors…**. Calendar writes an `.ics` snapshot into the
  `Calendars` subfolder of a shared folder. If File Sharing is off, the dialog
  asks before turning it on and sharing `/Shared`.
- **Every neighbor on YoreNet who can see this desktop under `/Neighbors` can
  read the file.** There is no per-person list. The default includes titles,
  times and places. Notes are off by default; you can opt in. **Busy times
  only** replaces every title with “Busy” and omits places and notes.
- Private notes, invitees, organizer names and addresses, and Buzz room names
  and passwords are never published. Invite copies organized by someone else
  are omitted. Publishing a synced shared calendar asks for a second confirmation
  because it may include other people's events.
- Calendar updates the file while it runs and catches up the next time it opens.
  **Stop Publishing** moves the file to Trash. Renaming a calendar leaves its
  published filename in place until you stop and publish it again. If its
  folder is no longer shared, the file stays local and the sidebar says
  “not shared.”

## Subscribe from Neighbors

- In Filer, browse a neighbor's shared folder under `/Neighbors`, right-click
  an `.ics` file, and choose **Subscribe in Calendar**. The calendar appears
  in the Calendars list with its own color. Its events are read-only and do not
  affect your availability or meeting presence.
- Calendar checks for updates when it opens, every 15 minutes, on **Refresh**,
  and when a Neighbors folder change reaches this desktop. To read the file it
  mounts the publisher's shared folder when it opens and on **Refresh**
  (it shows in Filer's sidebar while Calendar runs) and lets go when it quits.
  If you eject that folder, updates pause until you open Calendar or choose
  **Refresh**. If the publisher is offline or removes the file, Calendar keeps
  the last good copy and shows when it was fetched. **Unsubscribe…** moves
  only your cached folder to Trash.
- A subscription follows the publisher's computer name and file path. If they
  rename the computer or move the file, subscribe to the new path again.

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

- The tray shows how many events you have today. An invited event with a Buzz
  room gets a notice five minutes before it starts, with **Join** and **Later**.
  Calendar must be running for the notice to appear; it stays in the tray after
  you close its window. Other events do not yet have advance reminders.

## Meeting presence

- While Calendar is running, an in-progress timed event in **My Calendar** with
  an invitee or a Buzz room can show **In a meeting until 3:00 PM** in Buzz.
  Shared-calendar events, all-day events, declined invitations, and personal
  events with no invitees or room do not count. Closing Calendar's window leaves
  its tray running; quitting Calendar stops the announcement.
- Buzz sends this status to **everyone signed on to the Buzz lobby on YoreNet**,
  including people outside your Contacts. By default it sends only the end time:
  the title, location, attendees, notes, and room details stay hidden.
- Tick **Show title to buddies** in the event editor to include that event's
  title. This choice stays on your desktop, even when an invitation is updated.
  Turn off **Share my meetings** in Buzz Preferences or use the meeting row under
  your name in Buzz. Invisible status also omits the meeting.

## Meeting rooms

- Add at least one invitee, then choose **Meet in: Buzz room**. Saving gives
  that event a Buzz room and includes its password in each YorePost invite.
  Invitees see **Meet in: Buzz room** in Mail, without the password displayed.
- **Join Room** opens the room in Buzz before or during the meeting. The
  five-minute notice also has **Join**. Member names appear in Buzz after you
  join; private room names are not announced in public presence.
- YorePost seals the invitation. The room password hides the room itself,
  including its members and activity, and protects live lines, topic, presence,
  and history replies. The room name alone no longer leads to the room.
- Removing an attendee or marking them declined does not rotate the password
  they already received. To replace the key for newly broadcast lines, remove
  that person, turn **Meet in** to **None** and save, then choose **Buzz room**
  and save again. This mints a new password; everyone who should continue must
  leave the old room and rejoin with the updated invitation. The old password
  is cut off from the new room entirely. Rotation does not erase earlier messages.
- After the event ends, **Minutes** opens the same room. Each desktop keeps
  the messages it saw; when joining later, it can receive at most 100 lines
  from the last 24 hours from people currently inside. The complete history
  is not guaranteed to be available to a newcomer.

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
- Calendar shares busy blocks from **My Calendar** only. Each event rounds outward to 15 minutes before nearby blocks merge. Shared-calendar events, titles, locations, categories, and notes are never sent in an availability answer. All-day events do not block time.
- **Share My Availability** in Calendar's title menu controls who gets answers: **Nobody**, **My Buddies and People I've Met** (the default), or **Anyone**. Blocked Buzz buddies get a signed refusal. Choosing Nobody leaves the Calendar room while idle; opening Find a Time can join briefly to ask and leaves again when the requests finish.
- To answer while Calendar runs, your desktop announces that it runs Calendar in a YoreNet room. This exposes the same kind of app presence as the Buzz lobby. Opening Find a Time may connect YoreNet to ask; simply opening Calendar does not connect it for this feature.
- A person's last answer stays cached on this desktop for up to 30 days. If they are offline, the lighter lane says **as of** followed by when that answer was fetched. A refusal stays a refusal when cached.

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
  making a new calendar. YorePost seals the link to its recipient, but
  anyone who later obtains the link can join.
- If two desktops edit the same event while apart, Calendar shows one event
  with a warning badge. Open it and choose **Changed on two desktops —
  Choose…**, then **Keep This One** for the version to keep. The other file
  is deleted and that choice syncs to the group.
- Uncheck a calendar in the sidebar to hide it only on this desktop. Leaving
  a shared calendar stops sync here; you can keep its files as a local
  calendar or move its folder to Trash.
