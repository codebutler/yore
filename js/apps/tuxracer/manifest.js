// Extreme Tux Racer — the open-source downhill racer, via the TuxRacer.js
// WebGL2 port vendored under vendor/tuxracer/. index.js owns the canvas
// binding + RAF lifecycle; this manifest is pure data so importing it at
// boot stays cheap.

export const manifest = {
  label: "Tux Racer",
  kind: "app",
  category: "game",
  icon: "px-flag",
  description: "Tux Racer — race a penguin down icy mountain slopes.",
  keywords: ["tux", "racer", "racing", "penguin", "ski", "snow", "downhill", "game"],
  help: "js/apps/tuxracer/help.md",
  module: () => import("./index.js"),
};
