// What the New Project dialog offers — pure data. The New tab's templates,
// then the Examples tab's samples: each sample is a committed project under
// samples/, compiled and exercised by samples.test.ts and run in the browser
// by scripts/e2e/wrench-samples-smoke.mjs. Opening either kind makes a new
// draft; the shipped file is only ever read.

export interface TemplateEntry {
  readonly id: string;
  readonly title: string;
  /** One line, shown under the grid while the tile is selected. */
  readonly description: string;
  /** An ICON_ASSETS name, used by no other entry. */
  readonly icon: string;
}

export const SAMPLE_CATEGORIES = [
  { id: "apps", label: "Apps" },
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
  /** Libraries the sample imports: the path its import names → the sample
   *  file to put there. Opening the sample copies each one that is missing
   *  (an existing file there is the user's and is left alone). */
  readonly libraries?: Readonly<Record<string, string>>;
}

/** Where the samples keep the libraries they import. */
export const SAMPLE_LIBRARIES = "/Home/Library/Wrench/Libraries";

/** The Controls folder (F15.5): every project's Toolbox offers the
 *  UserControls of the packs in it. */
export const SAMPLE_CONTROLS = "/Home/Library/Wrench/Controls";

/** The New tab's project starters. */
export const TEMPLATES: readonly TemplateEntry[] = [
  {
    id: "blank",
    title: "Blank Project",
    description: "An empty project. Add a form, module, or run target when you need it.",
    icon: "plus-box",
  },
  {
    id: "form",
    title: "Form App",
    description: "One empty form, ready for controls and code.",
    icon: "window-frame",
  },
  {
    id: "code",
    title: "Code Only",
    description: "No forms: Main.run() builds its windows in code.",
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
    file: "hello-terminal.wrench",
    category: "apps",
    title: "Hello (Terminal)",
    description: "A command-line greeting that accepts an argument or asks for a name.",
    icon: "script",
  },
  {
    file: "telnet.wrench",
    category: "apps",
    title: "Telnet",
    description: "A terminal, TCP sockets, and ten favorites from the live text internet.",
    icon: "modem",
  },
  {
    file: "teapot.wrench",
    category: "apps",
    title: "Teapot",
    description: "The shaded Utah teapot: an OBJ resource, a MeshView, and drag-to-orbit.",
    icon: "tea",
  },
  {
    file: "hello.wrench",
    category: "apps",
    title: "Hello",
    description: "Type a name, click the button, get a greeting and an alert.",
    icon: "message",
  },
  {
    file: "bill-splitter.wrench",
    category: "apps",
    title: "Bill Splitter",
    description: "Split a bill to the cent — shared items, tax and tip, saved to a file.",
    icon: "calculator",
  },
  {
    file: "stopwatch.wrench",
    category: "apps",
    title: "Stopwatch",
    description: "A tray Timer counts into a Signal; a bound readout shows it. Access keys.",
    icon: "alarm-clock",
  },
  {
    file: "reaction-test.wrench",
    category: "games",
    title: "Reaction Test",
    description: "Wait for green, then click or press Space as fast as you can.",
    icon: "target",
  },
  {
    file: "countdown.wrench",
    category: "apps",
    title: "Countdown",
    description: "Ask for seconds, count them down, then ask whether to go again.",
    icon: "bomb",
  },
  {
    file: "address-book.wrench",
    category: "apps",
    title: "Address Book",
    description: "Store-bound DataTable, contact editor, undo and printing. Uses Contacts Library.",
    icon: "contact",
    libraries: {
      "/Home/Library/Wrench/Libraries/Contacts.wrench": "contacts-library.wrench",
    },
  },
  {
    file: "analog-clock.wrench",
    category: "apps",
    title: "Analog Clock",
    description: "A Canvas's Paint event draws the face; a Timer moves the hands.",
    icon: "clock",
  },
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
      "/Home/Library/Wrench/Libraries/Card Table.wrench": "card-table-library.wrench",
    },
  },
  {
    file: "hearts.wrench",
    category: "games",
    title: "Hearts",
    description: "Pass, play and score against three computer players. Uses Card Table Library.",
    icon: "heart",
    libraries: {
      "/Home/Library/Wrench/Libraries/Card Table.wrench": "card-table-library.wrench",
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
    file: "life.wrench",
    category: "apps",
    title: "Life",
    description: "A wallpaper: the Game of Life behind the windows, walls of living cells.",
    icon: "bug",
  },
  {
    file: "warp.wrench",
    category: "apps",
    title: "Warp",
    description: "A screensaver: stars stream out of the middle of the screen.",
    icon: "moon",
  },
  {
    file: "bouncing-shapes.wrench",
    category: "apps",
    title: "Bouncing Shapes",
    description: "A Canvas animates: Update moves the balls, Paint draws every frame.",
    icon: "paint-brush",
  },
  {
    file: "oscilloscope.wrench",
    category: "apps",
    title: "Oscilloscope",
    description: "Paths, a sweep gradient, a blur and dashes: a Canvas's Painter at work.",
    icon: "audio-waveform",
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
    file: "review-controls.wrench",
    category: "libraries",
    title: "Review Controls",
    description: "Rating, Scale and slotted Card controls. Used by Dinner Review.",
    icon: "package",
  },
  {
    file: "dinner-review.wrench",
    category: "apps",
    title: "Dinner Review",
    description: "Reusable ratings and containers. Uses Review Controls.",
    icon: "smile",
    libraries: {
      "/Home/Library/Wrench/Controls/Review Controls.wrench": "review-controls.wrench",
    },
  },
  {
    file: "minesweeper.wrench",
    category: "games",
    title: "Minesweeper",
    description: "The board is built at run time: one Button.new() per square.",
    icon: "flag",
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
  {
    file: "drag-and-drop.wrench",
    category: "apps",
    title: "Drag and Drop",
    description: "Drag fruit between lists, a note across the form, files in from Filer.",
    icon: "square-dashed-cursor",
  },
  {
    file: "glyph-finder.wrench",
    category: "apps",
    title: "Glyph Finder",
    description: "Http.fetch the icon catalogue, search it, copy a glyph's name.",
    icon: "search",
  },
  {
    file: "beat-box.wrench",
    category: "apps",
    title: "Beat Box",
    description: "A drum machine: Audio.tone on the audio clock, a spectrum scope.",
    icon: "music",
  },
  {
    file: "tasks-form.wrench",
    category: "apps",
    title: "Tasks (Form)",
    description: "Tasks and habits: persistence, undo and sharing, designed as a form.",
    icon: "checklist",
  },
  {
    file: "tasks-code.wrench",
    category: "apps",
    title: "Tasks (Code)",
    description: "The same Tasks UI and features, built entirely in code.",
    icon: "checkbox-on",
  },
  {
    file: "front-porch.wrench",
    category: "apps",
    title: "Front Porch",
    description: "What your neighbors see: your name, shared folders, web site, shell.",
    icon: "home",
  },
  {
    file: "shelf.wrench",
    category: "apps",
    title: "Shelf",
    description: "Packages and synced folders: install, remove, pause, copy an invite.",
    icon: "archive",
  },
  {
    file: "desk-setup.wrench",
    category: "apps",
    title: "Desk Setup",
    description: "The desktop's settings: accent, effects, screen saver, Talking Alerts.",
    icon: "settings-cog",
  },
  {
    file: "chat-room.wrench",
    category: "apps",
    title: "Chat Room",
    description: "One chat window: Buzz chat service or a raw YoreNet channel.",
    icon: "users",
  },
  {
    file: "hashtag-wall.wrench",
    category: "apps",
    title: "Hashtag Wall",
    description: "Nostr as you: Nostr.subscribe to a hashtag, Nostr.publish to add to it.",
    icon: "hash",
  },
  {
    file: "note-to-self.wrench",
    category: "apps",
    title: "Note to Self",
    description: "Mail over YoreNet: Mail.send to your own address, Mail.watch for what arrives.",
    icon: "mail",
  },
  {
    file: "contacts-library.wrench",
    category: "libraries",
    title: "Contacts Library",
    description: "Contact search, files and reports. Used by Address Book.",
    icon: "library",
  },
  {
    file: "signature.wrench",
    category: "apps",
    title: "Signature",
    description: "An add-in: signs another project through Wrench's own verbs.",
    icon: "pencil",
  },
  {
    file: "notes.wrench",
    category: "apps",
    title: "Notes",
    description: "Plain and formatted notes, drafts, undo, export, sharing and a tray.",
    icon: "notebook",
  },
  {
    file: "sketchbook.wrench",
    category: "apps",
    title: "Sketchbook",
    description: "Strokes, shapes and text on one page, with undo, sharing and SVG export.",
    icon: "brush",
  },
  {
    file: "flashcards.wrench",
    category: "apps",
    title: "Flashcards",
    description: "A deck of questions played by a Slide, in the window or full screen.",
    icon: "card",
  },
  {
    file: "ledger.wrench",
    category: "apps",
    title: "Ledger",
    description: "A budget in a Sheet: its formulas are worked out in Wren; exported as CSV.",
    icon: "dollar",
  },
];
