// The built-in game runs the same editable project listed in Wrench Examples.
import type { BuiltInAppManifest } from "../../sdk/system/apps.ts";

export const manifest: BuiltInAppManifest = {
  label: "Pinball",
  kind: "app",
  category: "game",
  icon: "px-zap",
  description: "Pinball arcade game.",
  keywords: ["pinball", "arcade", "flippers", "ball", "game"],
  help: "apps/pinball/help.md",
  wrench: new URL("../wrench/samples/pinball.wrench", import.meta.url).href,
};
