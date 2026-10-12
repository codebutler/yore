// The editable Wrench example is also the built-in desktop and window game.
import type { BuiltInAppManifest } from "../../sdk/system/apps.ts";

const wrench = new URL("../wrench/samples/invaders.wrench", import.meta.url).href;

export const wallpaperManifest: BuiltInAppManifest = {
  label: "Invaders",
  kind: "wallpaper",
  category: "wallpaper",
  icon: "px-alien",
  help: "apps/invaders/help.md",
  wrench,
};

export const appManifest: BuiltInAppManifest = {
  label: "Invaders",
  kind: "app",
  category: "game",
  icon: "px-alien",
  description: "Space Invaders shoot-em-up.",
  keywords: ["invaders", "space invaders", "shooter", "arcade", "aliens", "game"],
  help: "apps/invaders/help.md",
  scheme: "invaders",
  wrench,
};
