// The editable Wrench example is also the built-in desktop and window game.
import type { BuiltInAppManifest } from "../../sdk/system/apps.ts";

const wrench = new URL("../wrench/samples/walls.wrench", import.meta.url).href;

export const wallpaperManifest: BuiltInAppManifest = {
  label: "Walls",
  kind: "wallpaper",
  category: "wallpaper",
  icon: "px-volleyball",
  help: "apps/walls/help.md",
  wrench,
};

export const appManifest: BuiltInAppManifest = {
  label: "Walls",
  kind: "app",
  category: "game",
  icon: "px-volleyball",
  description: "Pong-style paddle game.",
  keywords: ["walls", "pong", "paddle", "ball", "arcade", "game"],
  help: "apps/walls/help.md",
  scheme: "walls",
  wrench,
};
