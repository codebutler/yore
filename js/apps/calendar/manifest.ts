// Calendar (v2) manifest — month/week/day/agenda + VFS-backed events. Slice C
// (month view + navigation) is live; later slices add the editor + other views +
// sidebar (docs/superpowers/calendar-parity-spec.md, task #79).
export const manifest = {
  id: "calendar",
  title: "Calendar",
  icon: "px-calendar-2",
  kind: "app" as const,
  category: "tool" as const,
  description: "Calendar with events and reminders.",
  keywords: ["calendar", "schedule", "events", "dates", "agenda", "appointments", "ical"],
};
