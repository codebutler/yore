export const manifest = {
  label: "Calendar",
  kind: "app",
  category: "tool",
  icon: "px-calendar-2",
  description: "Calendar with events and reminders.",
  keywords: ["calendar", "schedule", "events", "dates", "agenda", "appointments", "ical"],
  module: () => import("./index.js"),
};
