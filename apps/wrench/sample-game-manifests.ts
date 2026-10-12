// Wrench examples that are also launchable games. The project remains the
// single source of game code; these rows give it a Start menu icon and help.
import type { BuiltInAppManifest } from "../../sdk/system/apps.ts";

const project = (file: string) => new URL(`./samples/${file}.wrench`, import.meta.url).href;

export const reactionTestManifest: BuiltInAppManifest = {
  label: "Reaction Test",
  kind: "app",
  category: "game",
  icon: "px-target",
  description: "Wait for green, then click or press Space as fast as you can.",
  help: "apps/wrench/game-help/reaction-test.md",
  wrench: project("reaction-test"),
};

export const tetrisManifest: BuiltInAppManifest = {
  label: "Tetris",
  kind: "app",
  category: "game",
  icon: "px-blocks",
  description: "Falling blocks with hold, ghost piece, and classic scoring.",
  help: "apps/wrench/game-help/tetris.md",
  wrench: project("tetris"),
};

export const solitaireManifest: BuiltInAppManifest = {
  label: "Solitaire",
  kind: "app",
  category: "game",
  icon: "px-spade",
  description: "Klondike, FreeCell, Spider, and Pyramid card games.",
  help: "apps/wrench/game-help/solitaire.md",
  wrench: project("solitaire"),
  libraries: {
    "/Home/Library/Wrench/Libraries/Card Table.wrench": "card-table-library.wrench",
  },
};

export const heartsManifest: BuiltInAppManifest = {
  label: "Hearts",
  kind: "app",
  category: "game",
  icon: "px-heart",
  description: "Pass, play, and score against three computer players.",
  help: "apps/wrench/game-help/hearts.md",
  wrench: project("hearts"),
  libraries: {
    "/Home/Library/Wrench/Libraries/Card Table.wrench": "card-table-library.wrench",
  },
};

export const ticTacToeManifest: BuiltInAppManifest = {
  label: "Tic-Tac-Toe",
  kind: "app",
  category: "game",
  icon: "px-grid-2x2",
  description: "Play locally or host and join a YoreLink match.",
  help: "apps/wrench/game-help/tic-tac-toe.md",
  wrench: project("tic-tac-toe"),
};

export const twentyQuestionsManifest: BuiltInAppManifest = {
  label: "20Q",
  kind: "app",
  category: "game",
  icon: "px-wrench-question",
  description: "A yes-or-no guessing game over an embedded catalogue.",
  help: "apps/wrench/game-help/20q.md",
  wrench: project("20q"),
};
