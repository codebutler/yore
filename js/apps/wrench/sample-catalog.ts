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
      "A TextBox, a Button and a Label: type a name, click, get a greeting and a MsgBox.",
    icon: "message",
  },
  {
    file: "tip-calculator.wrench",
    title: "Tip Calculator",
    description: "Change events recompute a tip and total as you type, from a bill and a slider.",
    icon: "calculator",
  },
  {
    file: "stopwatch.wrench",
    title: "Stopwatch",
    description: "A Timer ticks a display; Start/Stop and Reset buttons, with access keys.",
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
      "InputBox asks for seconds, a Timer counts down, and a MsgBox with an icon says time's up.",
    icon: "bomb",
  },
  {
    file: "print-demo.wrench",
    title: "Print Demo",
    description:
      "Me.printForm() prints the form as it looks; the Printer object prints the list as a two-page document.",
    icon: "printer",
  },
  {
    file: "address-book.wrench",
    title: "Address Book",
    description:
      "Two forms and a module: a list of contacts, a card to edit one (shown modally), saved in Documents.",
    icon: "book",
  },
];
