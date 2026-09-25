export const manifest = {
  label: "Clock",
  kind: "app",
  category: "accessories",
  icon: "px-clock",
  description: "Analog and digital clock with a month calendar.",
  keywords: ["clock", "time", "calendar", "date", "month", "watch", "analog", "digital"],
  help: "js/apps/clock/help.md",
  module: () => import("./index.ts"),

  // Scriptable surface — see docs/cross-app-scripting.md §7. The system
  // clock pins the year via sdk/std/time.js, so scripts read it from here
  // rather than the host's wall clock.
  verbs: {
    now: {
      description:
        "Return the current desktop time as a record: " +
        "{iso, year, month, day, hour, minute, second, weekday}.",
      args: {},
      returns: { type: "record" },
      jsMethod: "currentTime",
      raises: false, // read-only query — don't raise the window (issue #440)
    },
  },
};
