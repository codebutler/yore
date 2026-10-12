// The built-in game runs the same editable project listed in Wrench Examples.
import type { BuiltInAppManifest } from "../../sdk/system/apps.ts";

export const manifest: BuiltInAppManifest = {
  label: "Reversi",
  kind: "app",
  category: "game",
  icon: "px-target",
  description: "Reversi (Othello) board game.",
  keywords: ["reversi", "othello", "board game", "strategy", "game"],
  help: "apps/reversi/help.md",
  wrench: new URL("../wrench/samples/reversi.wrench", import.meta.url).href,
};
