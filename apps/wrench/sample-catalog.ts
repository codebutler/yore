// The New tab offers templates. Shipped game projects and their shared
// library live under samples/ and are installed as editable apps.

import { appDataFolder } from "../../sdk/system/files.ts";

export interface TemplateEntry {
  readonly id: string;
  readonly title: string;
  /** One line, shown under the grid while the tile is selected. */
  readonly description: string;
  /** An ICON_ASSETS name, used by no other entry. */
  readonly icon: string;
}

export const SAMPLE_CATEGORIES = [
  { id: "games", label: "Games" },
  { id: "libraries", label: "Libraries" },
] as const;

export type SampleCategory = (typeof SAMPLE_CATEGORIES)[number]["id"];

export interface SampleEntry {
  readonly category: SampleCategory;
  /** File under samples/. */
  readonly file: string;
  readonly title: string;
  /** One line, shown under the grid while the tile is selected. */
  readonly description: string;
  /** An ICON_ASSETS name, used by no other entry. */
  readonly icon: string;
  /** Libraries the sample imports: the name its import uses
   *  (`@libraries/Card Table.wrench`, a file in the user's library folder) →
   *  the sample file to put there. Opening the sample copies each one that is
   *  missing (an existing file there is the user's and is left alone). */
  readonly libraries?: Readonly<Record<string, string>>;
}

/** The import name of a library in the user's library folder (the
 *  `@libraries/` import root, sdk/wren/import-roots.ts). */
export function libraryImportName(title: string): string {
  return `@libraries/${title}.wrench`;
}

/** The Controls folder (F15.5): every project's Toolbox offers the
 *  UserControls of the packs in it. */
export function controlsFolder(): string {
  return `${appDataFolder("wrench")}/Controls`;
}

/** The New tab's project starters. */
export const TEMPLATES: readonly TemplateEntry[] = [
  {
    id: "blank",
    title: "Blank Project",
    description: "An empty project. Add a window, module, or run target when you need it.",
    icon: "plus-box",
  },
  {
    id: "form",
    title: "Window App",
    description: "One empty window, ready for controls and code.",
    icon: "window-frame",
  },
  {
    id: "code",
    title: "Code Only",
    description: "No designed windows: Main.run() builds its windows in code.",
    icon: "file-text",
  },
  {
    id: "terminal",
    title: "Terminal App",
    description: "A command that reads input and prints to its terminal.",
    icon: "terminal",
  },
  {
    id: "document",
    title: "Document App",
    description: "An editable text document with Save, drafts, and one window per file.",
    icon: "files",
  },
];

export const SAMPLES: readonly SampleEntry[] = [
  {
    file: "tetris.wrench",
    category: "games",
    title: "Tetris",
    description: "Seven-bag falling blocks, hold, ghost, classic scoring and MIDI music.",
    icon: "blocks",
  },
  {
    file: "solitaire.wrench",
    category: "games",
    title: "Solitaire",
    description: "Klondike, FreeCell, Spider and Pyramid on the shared Card Table Library.",
    icon: "spade",
    libraries: {
      "@libraries/Card Table.wrench": "card-table-library.wrench",
    },
  },
  {
    file: "hearts.wrench",
    category: "games",
    title: "Hearts",
    description: "Pass, play and score against three computer players. Uses Card Table Library.",
    icon: "heart",
    libraries: {
      "@libraries/Card Table.wrench": "card-table-library.wrench",
    },
  },
  {
    file: "card-table-library.wrench",
    category: "libraries",
    title: "Card Table Library",
    description: "Shared canvas card table, deck, history, sound and stats for card games.",
    icon: "card-text",
  },
  {
    file: "serpent.wrench",
    category: "games",
    title: "Serpent",
    description: "Play Serpent on the desktop or in a window; desktop windows become obstacles.",
    icon: "spiral",
  },
  {
    file: "tic-tac-toe.wrench",
    category: "games",
    title: "Tic-Tac-Toe",
    description: "One board: play locally, or Host/Join a YoreLink game.",
    icon: "grid-2x2",
  },
  {
    file: "20q.wrench",
    category: "games",
    title: "20Q",
    description: "A computer guesses your thing in 20 questions using an embedded catalogue.",
    icon: "wrench-question",
  },
  {
    file: "mines.wrench",
    category: "games",
    title: "Mines",
    description: "Clear a minefield in a window or around windows on the desktop.",
    icon: "warning-diamond",
  },
  {
    file: "arkanoid.wrench",
    category: "games",
    title: "Arkanoid",
    description: "Break bricks in a window or bounce a ball into desktop windows.",
    icon: "gamepad",
  },
  {
    file: "invaders.wrench",
    category: "games",
    title: "Invaders",
    description: "Defend a window or the desktop against a marching alien fleet.",
    icon: "alien",
  },
  {
    file: "chomp.wrench",
    category: "games",
    title: "Chomp",
    description: "Eat pellets and dodge ghosts in a window or around desktop windows.",
    icon: "ghost",
  },
  {
    file: "walls.wrench",
    category: "games",
    title: "Walls",
    description: "Grow walls to capture territory while balls bounce around desktop windows.",
    icon: "volleyball",
  },
  {
    file: "asteroids.wrench",
    category: "games",
    title: "Asteroids",
    description: "Vector ship, splitting rocks, UFOs, hyperspace, and extra lives.",
    icon: "asteroid",
  },
  {
    file: "pinball.wrench",
    category: "games",
    title: "Pinball",
    description: "Three balls, a chargeable plunger, bumpers, and live flippers.",
    icon: "zap",
  },
  {
    file: "reversi.wrench",
    category: "games",
    title: "Reversi",
    description: "Flip discs against a computer player that favors corners and edges.",
    icon: "circle",
  },
];
