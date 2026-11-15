import { itemAt } from "../../sdk/std/array.ts";
// The Make App dialog's body (F10) — widgets only. index.ts opens it in the
// toolkit dialog (`customDialog`) on the IDE window and hands what comes back
// to the droplet registry (sdk/wren/droplets.ts, makeApp).
//
// VB6's Make EXE dialog is copied only where pc has a counterpart: the name
// (the Start-menu label and file name), the icon, and where the app appears.
// Version tabs, company names and the like have no referent here.

import {
  Box,
  Checkbox,
  FormRow,
  Input,
  Select,
  ToolPalette,
  computed,
  dangerColor,
  foregroundColor as fg,
  signal,
  type ReadSignal,
  type Widget,
  Text,
} from "../../sdk/gui/toolkit.ts";

/** Icons a made app can wear: app-like glyphs from the system icon set. The
 *  first is Wrench's own, which a project with no icon uses. */
export const MADE_APP_ICONS: readonly { readonly id: string; readonly label: string }[] = [
  { id: "wrench", label: "Wrench" },
  { id: "clock", label: "Clock" },
  { id: "alarm-clock", label: "Alarm clock" },
  { id: "calendar", label: "Calendar" },
  { id: "calculator", label: "Calculator" },
  { id: "notebook", label: "Notebook" },
  { id: "note", label: "Note" },
  { id: "book-open", label: "Book" },
  { id: "bookmark", label: "Bookmark" },
  { id: "contact", label: "Contact" },
  { id: "users", label: "People" },
  { id: "mail", label: "Mail" },
  { id: "message", label: "Message" },
  { id: "article", label: "Article" },
  { id: "clipboard", label: "Clipboard" },
  { id: "checklist", label: "Checklist" },
  { id: "chart", label: "Chart" },
  { id: "briefcase", label: "Briefcase" },
  { id: "globe", label: "Globe" },
  { id: "cloud", label: "Cloud" },
  { id: "home", label: "Home" },
  { id: "camera", label: "Camera" },
  { id: "image", label: "Picture" },
  { id: "paint-brush", label: "Paint brush" },
  { id: "music", label: "Music" },
  { id: "gamepad", label: "Game" },
  { id: "trophy", label: "Trophy" },
  { id: "bomb", label: "Bomb" },
  { id: "target", label: "Target" },
  { id: "heart", label: "Heart" },
  { id: "spade", label: "Spade" },
  { id: "star-solid", label: "Star" },
  { id: "lightbulb", label: "Light bulb" },
  { id: "zap", label: "Lightning" },
  { id: "sparkles", label: "Sparkles" },
  { id: "crown", label: "Crown" },
  { id: "flag", label: "Flag" },
  { id: "cat", label: "Cat" },
  { id: "robot", label: "Robot" },
  { id: "ghost", label: "Ghost" },
];

export interface MakeAppChoice {
  readonly name: string;
  /** Bare icon name; "" = Wrench's. */
  readonly icon: string;
  readonly startMenu: boolean;
  readonly desktop: boolean;
  readonly target: string | null;
}

export interface MakeAppBody {
  readonly body: Widget;
  value(): MakeAppChoice;
  /** Why the choice cannot be made (the name), or null. */
  readonly problem: ReadSignal<string | null>;
}

/** `initial`: the project's name and icon, and — for a re-make — where the
 *  app already appears. `validate` names what is wrong with a name. */
export function makeAppBody(
  initial: MakeAppChoice,
  opts: {
    updating: boolean;
    validate: (name: string) => string | null;
    targets: readonly { id: string; label: string }[];
  },
): MakeAppBody {
  const name = signal(initial.name);
  const firstIcon = MADE_APP_ICONS[0];
  if (firstIcon === undefined) throw new Error("Make App icon list is empty");
  const icon = signal(initial.icon || firstIcon.id);
  const target = signal(initial.target ?? itemAt(opts.targets, 0)?.id ?? "");
  let startMenu = initial.startMenu;
  let desktop = initial.desktop;
  const problem = computed(() => opts.validate(name.get()));

  const nameField = new Input().w(240).value(initial.name).ariaLabel("App name");
  nameField.onInput((raw) => {
    name.set(raw);
  });
  const icons = new ToolPalette({ label: "App icon", columns: 10 })
    .groups([{ items: MADE_APP_ICONS.map((i) => ({ id: i.id, icon: i.id, label: i.label })) }])
    .bindValue(icon)
    .onPick((id) => {
      icon.set(id);
    });
  const row = (label: string, control: Widget) =>
    new FormRow(label, control, { labelWidth: 90, labelAlign: "left", gap: 8, align: "start" });
  const where = new Box()
    .flexCol()
    .gap(4)
    .children([
      new Checkbox("Start menu", startMenu).m(0).onChange((on) => (startMenu = on)),
      new Checkbox("Desktop shortcut", desktop).m(0).onChange((on) => (desktop = on)),
    ]);
  const note = new Text(
    opts.updating
      ? "Updates the installed copy. Your editable project stays in Home."
      : "Installs a launchable copy. Your editable project stays in Home.",
  )
    .size(12)
    .foreground(fg(0.6))
    .maxW(440)
    .preWrap();
  const error = new Text("")
    .size(12)
    .foreground(dangerColor())
    .bindText(computed(() => problem.get() ?? ""))
    .bindVisible(computed(() => problem.get() !== null));
  const body = new Box()
    .flexCol()
    .gap(10)
    .minW(440)
    .children([
      ...(opts.targets.length
        ? [
            row(
              "Run target",
              new Select()
                .entries(opts.targets.map((entry) => ({ value: entry.id, label: entry.label })))
                .bindValue(target)
                .w(240)
                .ariaLabel("App run target")
                .onChange((value) => {
                  target.set(value);
                }),
            ),
          ]
        : []),
      row("Name", new Box().flexCol().gap(4).children([nameField, error])),
      row("Icon", icons),
      row("Show in", where),
      note,
    ]);
  return {
    body,
    problem,
    value: () => ({
      name: name.get().trim(),
      icon: icon.get(),
      startMenu,
      desktop,
      target: target.get() || null,
    }),
  };
}
