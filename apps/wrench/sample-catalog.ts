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

export interface SampleEntry {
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

/** The New tab: a blank project (one empty Form1), or a project of code
 *  only (no forms; Main.run() builds its window). */
export const TEMPLATES: readonly TemplateEntry[] = [
  {
    id: "blank",
    title: "Blank Project",
    description: "One empty form, ready for controls and code.",
    icon: "plus-box",
  },
  {
    id: "code",
    title: "Code Only",
    description: "No forms: Main.run() builds its windows in code.",
    icon: "file-text",
  },
];

export const SAMPLES: readonly SampleEntry[] = [
  {
    file: "teapot.wrench",
    title: "Teapot",
    description: "The shaded Utah teapot: an OBJ resource, a MeshView, and drag-to-orbit.",
    icon: "tea",
  },
  {
    file: "hello.wrench",
    title: "Hello",
    description: "Type a name, click the button, get a greeting and an alert.",
    icon: "message",
  },
  {
    file: "bill-splitter.wrench",
    title: "Bill Splitter",
    description: "Split a bill to the cent — shared items, tax and tip, saved to a file.",
    icon: "calculator",
  },
  {
    file: "stopwatch.wrench",
    title: "Stopwatch",
    description: "A tray Timer counts into a Signal; a bound readout shows it. Access keys.",
    icon: "alarm-clock",
  },
  {
    file: "reaction-test.wrench",
    title: "Reaction Test",
    description: "Wait for green, then click or press Space as fast as you can.",
    icon: "target",
  },
  {
    file: "countdown.wrench",
    title: "Countdown",
    description: "Ask for seconds, count them down, then ask whether to go again.",
    icon: "bomb",
  },
  {
    file: "print-demo.wrench",
    title: "Print Demo",
    description: "Print the form as it looks, or a two-page list through the Printer.",
    icon: "printer",
  },
  {
    file: "address-book.wrench",
    title: "Address Book",
    description: "Two forms and a module: a contact list and a modal card to edit one.",
    icon: "contact",
  },
  {
    file: "card-file.wrench",
    title: "Card File",
    description: "A toolbar, a split view of cards and the open card, a status bar.",
    icon: "card-text",
  },
  {
    file: "analog-clock.wrench",
    title: "Analog Clock",
    description: "A Canvas's Paint event draws the face; a Timer moves the hands.",
    icon: "clock",
  },
  {
    file: "bouncer.wrench",
    title: "Bouncer",
    description: "A game that takes the whole desktop once made: Escape ends it.",
    icon: "gamepad",
  },
  {
    file: "serpent.wrench",
    title: "Serpent",
    description: "A game of snake on the whole desktop: the arrow keys steer, Escape leaves.",
    icon: "spiral",
  },
  {
    file: "life.wrench",
    title: "Life",
    description: "A wallpaper: the Game of Life behind the windows, walls of living cells.",
    icon: "bug",
  },
  {
    file: "warp.wrench",
    title: "Warp",
    description: "A screensaver: stars stream out of the middle of the screen.",
    icon: "moon",
  },
  {
    file: "bouncing-shapes.wrench",
    title: "Bouncing Shapes",
    description: "A Canvas animates: Update moves the balls, Paint draws every frame.",
    icon: "paint-brush",
  },
  {
    file: "sketch-pad.wrench",
    title: "Sketch Pad",
    description: "Draw with the mouse: strokes kept as points, all repainted by a Canvas's Paint.",
    icon: "pencil-hn",
  },
  {
    file: "oscilloscope.wrench",
    title: "Oscilloscope",
    description: "Paths, a sweep gradient, a blur and dashes: a Canvas's Painter at work.",
    icon: "audio-waveform",
  },
  {
    file: "tic-tac-toe.wrench",
    title: "Tic-Tac-Toe",
    description: "Lines draw the board, nine Labels are the cells, a Shape marks the win.",
    icon: "grid-2x2",
  },
  {
    file: "20q.wrench",
    title: "20Q",
    description: "A computer guesses your thing in 20 questions using an embedded catalogue.",
    icon: "wrench-question",
  },
  {
    file: "resizable-notes.wrench",
    title: "Resizable Notes",
    description: "Anchors, a Row and a Column keep the layout right as the window resizes.",
    icon: "note",
  },
  {
    file: "star-rating.wrench",
    title: "Star Rating",
    description: "A UserControl: five stars and a score, placed twice; each keeps its own.",
    icon: "star-solid",
  },
  {
    file: "review-controls.wrench",
    title: "Review Controls",
    description: "A Controls pack: Rating and Scale, offered in every project's Toolbox.",
    icon: "package",
  },
  {
    file: "dinner-review.wrench",
    title: "Dinner Review",
    description: "Places Rating and Scale from the Review Controls pack.",
    icon: "smile",
    libraries: { [`${SAMPLE_CONTROLS}/Review Controls.wrench`]: "review-controls.wrench" },
  },
  {
    file: "booking.wrench",
    title: "Booking",
    description: "A UserControl with a slot: titled Cards holding the form's own controls.",
    icon: "calendar",
  },
  {
    file: "minesweeper.wrench",
    title: "Minesweeper",
    description: "The board is built at run time: one Button.new() per square.",
    icon: "flag",
  },
  {
    file: "drag-and-drop.wrench",
    title: "Drag and Drop",
    description: "Drag fruit between lists, a note across the form, files in from Filer.",
    icon: "square-dashed-cursor",
  },
  {
    file: "glyph-finder.wrench",
    title: "Glyph Finder",
    description: "Http.fetch the icon catalogue, search it, copy a glyph's name.",
    icon: "search",
  },
  {
    file: "beat-box.wrench",
    title: "Beat Box",
    description: "A drum machine: Audio.tone on the audio clock, a spectrum scope.",
    icon: "music",
  },
  {
    file: "rolodex.wrench",
    title: "Rolodex",
    description: "Master/detail over a Store: linked detail boxes, rules as problems, History.",
    icon: "user",
  },
  {
    file: "shopping-list.wrench",
    title: "Shopping List",
    description: "Two people, one list: a tray Share hosts a session, a Store shares through it.",
    icon: "user-plus",
  },
  {
    file: "habits.wrench",
    title: "Habits",
    description: "A Store, a Timer and queries: one-way row formulas, a module's streak.",
    icon: "check-double",
  },
  {
    file: "todo-form.wrench",
    title: "Todo (Form)",
    description: "The to-do list designed: a Repeater over a tray Signal of Todo records.",
    icon: "checklist",
  },
  {
    file: "todo-code.wrench",
    title: "Todo (Code)",
    description: "No designed form: Main.run() builds its window in code; signals keep it current.",
    icon: "checkbox-on",
  },
  {
    file: "buzz-lounge.wrench",
    title: "Buzz Lounge",
    description: "A Buzz chat room from Wren: Chat.join, its history, members and topic.",
    icon: "buzz",
  },
  {
    file: "front-porch.wrench",
    title: "Front Porch",
    description: "What your neighbors see: your name, shared folders, web site, shell.",
    icon: "home",
  },
  {
    file: "shelf.wrench",
    title: "Shelf",
    description: "Packages and synced folders: install, remove, pause, copy an invite.",
    icon: "archive",
  },
  {
    file: "desk-setup.wrench",
    title: "Desk Setup",
    description: "The desktop's settings: accent, effects, screen saver, Talking Alerts.",
    icon: "settings-cog",
  },
  {
    file: "two-player-tic-tac-toe.wrench",
    title: "Tic-Tac-Toe for Two",
    description: "Two desktops, one board: host a YoreLink session, send the invite, and play.",
    icon: "handshake",
  },
  {
    file: "chat-room.wrench",
    title: "Chat Room",
    description: "A YoreNet chat room: Rooms.join, a channel, who comes and goes.",
    icon: "users",
  },
  {
    file: "hashtag-wall.wrench",
    title: "Hashtag Wall",
    description: "Nostr as you: Nostr.subscribe to a hashtag, Nostr.publish to add to it.",
    icon: "hash",
  },
  {
    file: "note-to-self.wrench",
    title: "Note to Self",
    description: "Mail over YoreNet: Mail.send to your own address, Mail.watch for what arrives.",
    icon: "mail",
  },
  {
    file: "sticky-notes.wrench",
    title: "Sticky Notes",
    description: "Make it an app: a window per note, a tray icon, New ▸ Sticky Note, a verb.",
    icon: "sticker",
  },
  {
    file: "contacts-library.wrench",
    title: "Contacts Library",
    description: "A library: a Contacts class any project can import by its path.",
    icon: "library",
  },
  {
    file: "phone-book.wrench",
    title: "Phone Book",
    description: "Imports the Contacts library and shows its address book.",
    icon: "book",
    libraries: { [`${SAMPLE_LIBRARIES}/Contacts.wrench`]: "contacts-library.wrench" },
  },
  {
    file: "signature.wrench",
    title: "Signature",
    description: "An add-in: signs another project through Wrench's own verbs.",
    icon: "pencil",
  },
  {
    file: "jotter.wrench",
    title: "Jotter",
    description: "A document app: a window per .jot file, with drafts, Save…, recents and Undo.",
    icon: "notebook",
  },
  {
    file: "memo.wrench",
    title: "Memo",
    description: "Formatted letters: bold, italic, underline and lists, exported as a web page.",
    icon: "article",
  },
  {
    file: "sketchbook.wrench",
    title: "Sketchbook",
    description: "A pencil and a fill on a page with handles; exported as SVG.",
    icon: "brush",
  },
  {
    file: "flashcards.wrench",
    title: "Flashcards",
    description: "A deck of questions played by a Slide, in the window or full screen.",
    icon: "card",
  },
  {
    file: "ledger.wrench",
    title: "Ledger",
    description: "A budget in a Sheet: its formulas are worked out in Wren; exported as CSV.",
    icon: "dollar",
  },
  {
    file: "poster.wrench",
    title: "Poster",
    description: "Shapes and text on a VectorCanvas, dragged into place, saved as SVG.",
    icon: "shapes",
  },
];
