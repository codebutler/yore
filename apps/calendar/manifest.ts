import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Calendar",
  kind: "app",
  category: "personal",
  icon: "px-calendar-2",
  description: "Calendar with events and reminders.",
  credits: [CREDITS.trystero],
  keywords: ["calendar", "schedule", "events", "dates", "agenda", "appointments", "ical"],
  help: "apps/calendar/help.md",
  mailKinds: [
    "calendar-invite",
    "calendar-share",
    "calendar-update",
    "calendar-cancel",
    "calendar-counter",
    "calendar-rsvp",
  ],
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
  fileActions: [
    {
      id: "subscribe",
      label: "Subscribe in Calendar",
      icon: "px-calendar-2",
      match: { ext: "ics", under: "/Neighbors" },
    },
  ],

  // Scriptable surface — see docs/app-isolation.md §4. Store-backed:
  // verbs work whether or not the window is open. Times are ISO strings
  // ("2026-06-11" or "2026-06-11T09:00"), parsed in local time.
  scripting: () => import("./scripting.ts"),
  verbs: {
    addEvent: {
      description:
        "Create a calendar event. `end` defaults to one hour after `start`; " +
        "`category` is work/personal/birthday/holiday/travel/other (default personal).",
      args: {
        title: { type: "string" },
        start: { type: "string" },
        end: { type: "string", optional: true },
        allDay: { type: "bool", optional: true },
        location: { type: "string", optional: true },
        notes: { type: "string", optional: true },
        category: { type: "string", optional: true },
      },
      returns: { type: "string", description: "the new event id" },
    },
    eventsBetween: {
      description:
        "Return events overlapping [from, to) as {id, title, start, end, allDay, location, category}.",
      args: {
        from: { type: "string" },
        to: { type: "string" },
      },
      returns: { type: "list", of: "record" },
      raises: false, // read-only query — don't raise the window (issue #440)
    },
  },

  events: {
    changed: {
      description:
        "A calendar event was created, updated, or deleted. " +
        "Payload: {kind, id?, event?} — kind is create/update/delete/reload.",
      payload: {
        kind: { type: "string" },
        id: { type: "string", optional: true },
        event: { type: "record", optional: true },
      },
      // Existing internal store topic (apps/calendar/store.js).
      topic: "yore.calendar.events.changed",
    },
  },
};
