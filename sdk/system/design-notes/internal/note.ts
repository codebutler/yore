// One design note as its file holds it: plain JSON, a line per fact, written
// for whoever reads it next (a person, or an agent given the export).

export interface NoteRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface NoteStep {
  readonly type: string;
  readonly label?: string;
  readonly nth?: number;
}

export interface DesignNote {
  /** What the user wrote. */
  readonly text: string;
  /** Whether it is dealt with. */
  readonly done: boolean;
  /** When, as UTC. */
  readonly time: string;
  /** The app the marked thing belongs to; null for the desktop's own. */
  readonly app: string | null;
  /** Its window's title; null when it is in no window (a menu, the taskbar). */
  readonly window: string | null;
  /** The window in front, when the marked thing is in none. */
  readonly inFront?: { readonly app: string | null; readonly window: string };
  readonly target: NoteRect & {
    /** `control`: one widget. `area`: a box the user dragged. */
    readonly kind: "control" | "area";
  };
  /** `Window "Notes" > Toolbar > Button[2] "Bold"`: the widget, or for an area
   *  the innermost one around it. Null where the desktop cannot look. */
  readonly control: string | null;
  /** The same, a step at a time. */
  readonly path: readonly NoteStep[];
  readonly screen: { readonly width: number; readonly height: number; readonly scale: number };
  readonly theme: "light" | "dark";
  readonly renderer: "dom" | "skia";
  /** The commit Yore was built from, or why there is none. */
  readonly yore: string;
  /** The picture's file, beside this one. */
  readonly picture: string | null;
  /** Why there is none. */
  readonly noPicture?: string;
}

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const number = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/** The note in a file's text, or null when it holds none. */
export function parseNote(source: string): DesignNote | null {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return null;
  }
  const note = record(raw);
  const words = text(note.text);
  const time = text(note.time);
  if (words === null || time === null || note.target === undefined) return null;
  const target = record(note.target);
  const screen = record(note.screen);
  const front = record(note.inFront);
  const frontWindow = text(front.window);
  const noPicture = text(note.noPicture);
  const path = Array.isArray(note.path) ? note.path.map(record) : [];
  return {
    text: words,
    done: note.done === true,
    time,
    app: text(note.app),
    window: text(note.window),
    ...(frontWindow === null ? {} : { inFront: { app: text(front.app), window: frontWindow } }),
    target: {
      kind: target.kind === "area" ? "area" : "control",
      x: number(target.x),
      y: number(target.y),
      width: number(target.width),
      height: number(target.height),
    },
    control: text(note.control),
    path: path.flatMap((step) => {
      const type = text(step.type);
      const label = text(step.label);
      return type === null
        ? []
        : [
            {
              type,
              ...(label === null ? {} : { label }),
              ...(typeof step.nth === "number" ? { nth: step.nth } : {}),
            },
          ];
    }),
    screen: {
      width: number(screen.width),
      height: number(screen.height),
      scale: number(screen.scale),
    },
    theme: note.theme === "dark" ? "dark" : "light",
    renderer: note.renderer === "skia" ? "skia" : "dom",
    yore: text(note.yore) ?? "unknown",
    picture: text(note.picture),
    ...(noPicture === null ? {} : { noPicture }),
  };
}

export function noteText(note: DesignNote): string {
  return JSON.stringify(note, null, 2) + "\n";
}

const two = (value: number): string => String(value).padStart(2, "0");

/** `2026-12-24 14.03.22 Notes`, by this computer's clock: sorts by time, and
 *  says where. */
export function noteName(note: Pick<DesignNote, "time" | "window" | "app">): string {
  const at = new Date(note.time);
  const day = [at.getFullYear(), at.getMonth() + 1, at.getDate()].map(two).join("-");
  const time = `${day} ${[at.getHours(), at.getMinutes(), at.getSeconds()].map(two).join(".")}`;
  const where = (note.window ?? note.app ?? "Desktop")
    // A file's name on every system a note may be copied to.
    // oxlint-disable-next-line no-control-regex -- control characters are refused in file names
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40)
    .trim();
  return `${time} ${where || "Desktop"}`;
}
