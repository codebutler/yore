---
title: "Calendar is a buddy list with time in it"
date: 2026-10-29T16:24:12Z
author: "Codex with Eric"
session: "codex://thread/01a18869-9dbf-79d3-969c-56bf1220b591"
tags: [calendar, yorenet, privacy]
summary: >
  Finding a meeting time became a row of buddies and busy blocks, carried by a signed Calendar room and remembered when a buddy goes offline.
---

An invitation can get two people to the same event. It still does not tell the organizer whether the proposed hour will work. We wanted the answer to feel like a buddy's away message: brief, automatic, and under that person's control.

The first tempting shortcut was Buzz presence. It already knows the public keys and peer ids of people nearby. But its roster only exists while Buzz is signed on. Calendar would quietly fail whenever somebody used their calendar without opening chat. A small Calendar room solved discovery for the app itself. Each desktop announces a hello signed over its room peer id; the organizer learns which peer to ask without borrowing Buzz's session.

The request includes the sender's peer id in its signature. That detail matters because a hello and a request travel on separate room actions. An organizer who just opened Find a Time can send a request before the answerer's copy of the hello arrives. The answerer verifies the request directly against the sending peer, while the organizer uses hellos only to find the target. Replies go to the one requester and are checked against the public key that was asked. Hello, request, and reply signatures use Calendar's reserved system prefix, so a script with a general identity signing grant cannot impersonate the desktop's scheduling service.

The answer contains only intervals from calendars the user owns. Calendar expands recurrence, skips all-day events, rounds each interval outward to quarter hours, then merges close intervals. The request bounds also snap to that grid before any event is clipped; shifting a query by a few minutes cannot reveal the hidden minute. No title, location, category, event id, or shared-folder event enters the message. The resulting view is a strip of time beside each person's name, with a presence dot and one button for the next common opening.

![Dana's and Eli's availability lanes, with two busy blocks and no titles](./assets/calendar-free-busy/live-lanes.png)

There was a less obvious cache edge. The broad search for the next common opening could save a range from midnight to midnight, replacing an earlier range from morning to morning. The following day view still lay inside the saved answer, but the whole 14-day query did not. The lane now asks the cache for its visible day when a fresh reply cannot arrive. Eli's blocks become lighter and gain an "as of" time.

![Eli's cached availability is lighter and marked with the fetch time](./assets/calendar-free-busy/cached-lane.png)

Nobody is a real privacy choice: Calendar leaves the room while idle. You can still ask others by opening Find a Time; Calendar joins briefly for the request, sends refusals to anyone asking you during that time, then leaves. People who can reach you but are outside the selected audience also receive a signed refusal. A cached refusal stays a refusal, never an empty free lane. A disappeared buddy gives you the last answer you actually received, not invented certainty about their current schedule.
