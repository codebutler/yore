export const manifest = {
  label: "Clock",
  kind: "app",
  category: "tool",
  icon: "px-clock",
  description: "Analog clock face, digital time, and month calendar.",
  keywords: ["clock", "time", "calendar", "watch", "month", "date"],
  module: () => import("./index.js"),
};
