// Lazy: window + tray icon are created on first launch. The pet sim
// only ticks while the app is loaded; it no longer runs from boot.
export const manifest = {
  label: "Egg",
  kind: "app",
  category: "game-beta",
  icon: "px-egg",
  description: "Virtual pet you raise from an egg.",
  keywords: ["pet", "tamagotchi", "egg", "virtual pet", "creature", "game"],
  help: "js/apps/egg/help.md",
  module: () => import("./index.js"),
};
