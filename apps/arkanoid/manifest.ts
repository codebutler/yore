// The editable Wrench example is also the built-in desktop and window game.
import type { BuiltInAppManifest } from "../../sdk/system/apps.ts";

const wrench = new URL("../wrench/samples/arkanoid.wrench", import.meta.url).href;

export const wallpaperManifest: BuiltInAppManifest = {
  label: "Arkanoid",
  kind: "wallpaper",
  category: "wallpaper",
  icon: "px-gamepad",
  help: "apps/arkanoid/help.md",
  wrench,
};

export const appManifest: BuiltInAppManifest = {
  label: "Arkanoid",
  kind: "app",
  category: "game",
  icon: "px-gamepad",
  description: "Arkanoid brick-breaker game.",
  keywords: ["arkanoid", "breakout", "brick", "paddle", "ball", "arcade", "game"],
  help: "apps/arkanoid/help.md",
  scheme: "arkanoid",
  wrench,
};
