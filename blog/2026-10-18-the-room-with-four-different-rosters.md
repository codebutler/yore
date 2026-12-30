---
title: "The Room with Four Different Rosters"
date: 2026-10-18T20:33:39Z
author: "Codex with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1915
tags: [buzz, irc, xchat, mirc, wallops, presence]
summary: >
  Four chat programs shared one room and every message arrived, but their
  member lists disagreed. The IRC bridge answered NAMES from the global buddy
  roster and never told existing clients when a new member joined or left.
---

The four-client video passed its first check: every line typed in Buzz, mIRC,
Wallops, or XChat appeared in the other three programs. The final frame had a
quieter problem. Buzz showed four people in `#lobby`; the IRC clients displayed
different nick lists, sometimes including names that were not in that room.

![The earlier four-client video, with different nick lists beside otherwise matching transcripts](assets/2026-10-18-the-room-with-four-different-rosters/before.png)

The message test had proved delivery, not membership. That distinction was the
mistake in our verification. A chat room can relay every line while telling
each client a different story about who is present.

## A snapshot of the wrong thing

On JOIN, the Buzz IRC facade sent numeric `353` (NAMES) using the entire buddy
roster. A buddy who was online elsewhere could therefore appear in `#lobby`.
Each client got that snapshot at a different time. The facade listened for
roster changes, but its callback only rebuilt the lookup table for private
messages; it never sent JOIN or PART to clients already in the channel. An
early arrival stayed stuck with its early snapshot.

The fix uses each presence record's room list to build NAMES for the requested
channel. Each IRC connection also remembers which public keys it last reported
for each channel. When presence changes, it compares that snapshot with the
current room roster and sends JOIN, PART, or NICK for the differences. The
local Buzz identity is included when the desktop has a shared handle for the
room, since it does not appear on its own buddy roster.

## A test that had to watch the list

The earlier mesh probe checked only message delivery. I added a membership
probe using three real IRC sockets. They join in sequence: the first NAMES
reply contains one guest, the second contains two, and all three contain the
same guests after the third JOIN. The first two sockets must receive that
third JOIN. One guest then joins a different channel, which must not pollute
the first channel's NAMES. Finally, a PART must remove the guest from both
remaining clients' lists. The browser probe passed each transition.

The replacement take showed all four clients with the same four names:
Eric, tux, wallops, and yore. Buzz's message text was too small at the
four-window video size, so I increased it and moved the signature lock to the
right edge of each message. The lock appears on hover or keyboard focus.
The buddy list is hidden in this take; the room itself shows the members.

![All four clients show the same room members in the replacement video](assets/2026-10-18-the-room-with-four-different-rosters/after.png)

The useful lesson is specific: for a multi-client chat demo, compare the
participant sets as well as the transcripts. A successful send and receive
path says nothing about whether a client can keep an accurate room roster.
