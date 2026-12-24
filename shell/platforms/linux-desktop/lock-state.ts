// What the lock (lock.ts) tells what shows it (lock-view.ts).

export type LockMode = "waiting" | "checking" | "refused" | "failed";
/** What can be pressed on the lock screen, and where Tab goes. */
export type LockControl = "answer" | "keyboard" | "sleep" | "ok";
export interface LockState {
  readonly mode: LockMode;
  /** What the system asks beside the password (a code), in its own words;
   *  null for the password. */
  readonly question: { readonly text: string; readonly secret: boolean } | null;
  /** How many characters are typed. */
  readonly typed: number;
  /** The character the caret is before. */
  readonly caret: number;
  /** The characters that are selected, from and to; the same where none is. */
  readonly selected: readonly [number, number];
  /** What is typed, where it is no secret. */
  readonly answer: string;
  readonly message: string;
  readonly capsLock: boolean;
  /** The layout the keyboard types by, where it has another too. */
  readonly keyboard: string | null;
  /** Whether the computer can be put to sleep from here. */
  readonly canSleep: boolean;
  readonly focus: LockControl;
  /** The button that is held down. */
  readonly pressed: LockControl | null;
}

export const LOCK_STATE: LockState = {
  mode: "waiting",
  question: null,
  typed: 0,
  caret: 0,
  selected: [0, 0],
  answer: "",
  message: "",
  capsLock: false,
  keyboard: null,
  canSleep: false,
  focus: "answer",
  pressed: null,
};

export interface LockScreen {
  /** The number of what is on the screens, which is all that a screen reader
   *  is told of. */
  readonly root: number;
  show(state: LockState): void;
  /** What is at a point of the desktop. */
  at(x: number, y: number): LockControl | null;
  /** Which of them one of its widgets is, by its number. */
  control(widget: number): LockControl | null;
  close(): void;
}
