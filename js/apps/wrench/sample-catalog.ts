// The samples gallery ("New From Template…") — pure data. Each entry is a
// committed project under samples/, compiled and exercised by
// samples.test.ts and run in the browser by scripts/e2e/wrench-samples-smoke.mjs.

export interface SampleEntry {
  /** File under samples/. */
  readonly file: string;
  readonly title: string;
  readonly description: string;
  readonly icon: string;
}

export const SAMPLES: readonly SampleEntry[] = [
  {
    file: "hello.wrench",
    title: "Hello",
    description:
      "A TextBox, a Button and a Label: type a name, click, get a greeting and a Dialog.alert.",
    icon: "message",
  },
  {
    file: "bill-splitter.wrench",
    title: "Bill Splitter",
    description:
      "Who owes what: people, shared and uneven items, tax and tip, split to the cent in a Bill module; Rows and Columns, Dialog.saveFile/openFile and the clipboard.",
    icon: "calculator",
  },
  {
    file: "stopwatch.wrench",
    title: "Stopwatch",
    description: "Timer.every ticks a display; Start/Stop and Reset buttons, with access keys.",
    icon: "clock",
  },
  {
    file: "reaction-test.wrench",
    title: "Reaction Test",
    description:
      "Key and mouse events with arguments: wait for green, then click or press Space as fast as you can.",
    icon: "target",
  },
  {
    file: "countdown.wrench",
    title: "Countdown",
    description:
      "Dialog.prompt asks for seconds, Timer.every counts down, and Dialog.show asks whether to go again.",
    icon: "bomb",
  },
  {
    file: "print-demo.wrench",
    title: "Print Demo",
    description:
      "this.printForm() prints the form as it looks; a PrintDocument sent with Printer.print is the list on two pages.",
    icon: "printer",
  },
  {
    file: "address-book.wrench",
    title: "Address Book",
    description:
      "Two forms and a module: a list of contacts, a card to edit one (shown modally), saved in Documents.",
    icon: "book",
  },
  {
    file: "analog-clock.wrench",
    title: "Analog Clock",
    description:
      "A PictureBox's Paint event draws the face and hands; a Timer refreshes it every second.",
    icon: "clock",
  },
  {
    file: "tic-tac-toe.wrench",
    title: "Tic-Tac-Toe",
    description:
      "Lines draw the grid inside a PictureBox board; nine Labels are the cells; a Shape frames the result.",
    icon: "grid-2x2",
  },
  {
    file: "resizable-notes.wrench",
    title: "Resizable Notes",
    description:
      "Resize the window: a Row toolbar stretches, anchored notes grow, a Column keeps to the right edge, Form_Resize reports the size, and the title's menu (File, View) and a right-click Edit menu drive it.",
    icon: "expand",
  },
  {
    file: "minesweeper.wrench",
    title: "Minesweeper",
    description:
      "The board is made at run time — Button.new() per square, each with its own onClick closure; three level buttons share one handler and form a Group.",
    icon: "flag",
  },
  {
    file: "drag-and-drop.wrench",
    title: "Drag and Drop",
    description:
      "Drag fruit between two lists (DragOver lights the target), drag a note across the form, and drop files from Filer to list their paths.",
    icon: "square-dashed-cursor",
  },
];
