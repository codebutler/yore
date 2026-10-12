// The built-in game runs the same editable project listed in Wrench Examples.
import type { BuiltInAppManifest } from "../../sdk/system/apps.ts";

export const manifest: BuiltInAppManifest = {
  label: "Asteroids",
  kind: "app",
  category: "game",
  icon: "px-asteroid",
  description: "Asteroids spaceship shooter.",
  keywords: ["asteroids", "shooter", "arcade", "spaceship", "space", "game"],
  help: "apps/asteroids/help.md",
  scheme: "asteroids",
  wrench: new URL("../wrench/samples/asteroids.wrench", import.meta.url).href,
};
