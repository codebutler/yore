// Asteroids is app-only (no wallpaper twin). Claims the short URL
// scheme `asteroids:` so links open the windowed app. See
// sdk/system/urls.js.
export const appManifest = {
  label: "Asteroids",
  kind: "app",
  category: "game-beta",
  icon: "px-asteroid",
  description: "Asteroids spaceship shooter.",
  keywords: ["asteroids", "shooter", "arcade", "spaceship", "space", "game"],
  help: "js/apps/asteroids/help.md",
  scheme: "asteroids",
  module: () => import("./app.ts"),
};
