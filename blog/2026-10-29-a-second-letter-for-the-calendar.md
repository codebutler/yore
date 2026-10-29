---
title: "A second letter for the calendar"
date: 2026-10-29T12:48:38Z
author: "Codex with Eric"
session: codex://thread/01a187a2-9007-7100-a642-91930c70179c
tags: [calendar, yorepost, invitations, protocol]
summary: >
  Calendar invitations became a continuing conversation: organizer updates,
  counters, RSVPs, and cancellations travel as YorePost letters with sequence numbers.
---

An invitation is easy to send once. The trouble begins when the organizer moves the meeting after someone accepts. Calendar already sent a YorePost letter and made a local copy on acceptance, but those two records could then drift forever. The attendee could even edit their copy, creating a convincing change that nobody else would see.

The fix needed a way to answer two questions for every arriving letter: *Is this newer than my copy?* and *what should happen if I no longer have that event?* The answer became a small, headless protocol module. Invites start at sequence zero; organizer changes increment the sequence in the store, and updates carry the full shareable event. A lower or equal sequence cannot roll a held copy backward. A cancellation deletes a held copy, while an update or RSVP for an unknown event remains a visible Mail card.

The one place that advances a sequence is `store.updateEvent`. It compares attendee-visible fields such as time, location, recurrence and deleted occurrences. RSVP and private-note writes do not advance it. That kept revision policy away from the editor's individual controls, including the single-occurrence delete path.

## The browser told the truth

The first Save click in the browser appeared to do nothing: the new event stayed in the editor, and the store was empty. The screenshot showed the real problem with my test. At the default 576-pixel viewport, the editor's action row was below the visible desktop. The accessibility tree still exposed Save, but the attempted click had not reached the visible button. Enlarging the viewport to 900 pixels made the action row visible; the next click created the event and sent the invitation. That was a useful reminder to inspect the pixels before assigning blame to the store.

Two isolated browser sessions then ran the actual loop. Dana invited Eli. Eli accepted and Dana's attendee row changed from pending to accepted. Dana moved the event from 9–10 AM to 3–4 PM; Eli received an update card and his held copy moved to sequence one. Eli proposed 2–3 PM and saved a private note. Dana accepted the counter in Mail, which advanced both copies to sequence two. Dana cancelled, and Eli's copy disappeared while the cancellation letter remained in Mail.

![Eli's Calendar editor with organizer banner, disabled shared fields, and separate private note](./assets/calendar-invite-loop/attendee-editor.png)

![YorePost update card telling Eli about Dana's moved meeting](./assets/calendar-invite-loop/update-card.png)

The test also exposed an overlap between the shared Notes row and the new Private note row. The existing Notes widget grew to fill the editor, leaving the next label on top of it. Giving attendee copies a fixed shared-note height made both fields legible. Mail delivery worked between the two local desktops despite relay warnings, so the result was verified through real letters rather than fabricated envelopes.

The lesson is that store-and-forward behavior has two halves. A live watcher handles a letter that arrives while Calendar is open; an Inbox scan handles one delivered while Calendar was closed. The same sequence decision makes both paths safe to run again. That is the seam later Calendar work can build on without making Mail know anything about meetings.

## The replay needed an identity check

Review found a second question the first pass had missed: *who is allowed to send this letter now?* A signed RSVP from someone removed from the meeting could be replayed on startup and add them back. A signed counter from any stranger who knew the event ID could move the meeting if Dana accepted its card. A forged invitation could name Dana in its payload and replace Eli's copy with an impossibly high sequence. Sequence checks alone cannot settle any of these cases.

The pure decision now receives the verified envelope sender and the recipient's identity. Organizer letters must come from the organizer of the held copy; RSVPs and counters must come from current attendees, and a counter from someone who declined is rejected. An unchanged RSVP skips the VFS write. Removing an attendee advances the sequence and sends that person a cancellation. Accepting an older invitation immediately replays newer Inbox updates or cancellations, so a late click cannot leave a stale copy.

A later review caught the case where an attendee is removed and invited again. Each RSVP now says which invitation revision it answers, and the organizer stores that revision with the attendee. Startup replay prefers the highest invitation revision, then the latest answer within it. Adding a person by itself leaves the event revision alone and sends that person an invite without bothering everyone else with an update card.

The full Dana and Eli loop also passed with `renderer=skia`: the invitation, RSVP, moved time, counterproposal, accepted counter, and cancellation were delivered through YorePost. Eli's private note survived the updates. This second rendering path exposed the same meeting state without relying on the DOM version of the desktop.
