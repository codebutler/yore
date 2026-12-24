// What the Chooser asks and tells, each a sheet on its window.
import {
  accentColor as accent,
  Box,
  Checkbox,
  Color,
  computed,
  dangerColor as danger,
  effect,
  FormRow,
  Icon,
  Input,
  Text,
  type IconName,
  type ReadSignal,
  type Widget,
  type Window,
} from "../../../../sdk/gui/toolkit.ts";
import { customDialog } from "../../../../sdk/system/dialog.ts";
import { openDialog } from "../../../../sdk/system/dialog/internal/open-dialog.ts";
import type { NearbyKindId, NearbyQuestion, NearbyThing } from "../../../../sdk/system/nearby.ts";
import { iconOf, propertiesOf } from "./words.ts";

/** The window a sheet is on, and what takes the sheet away. */
export interface On {
  readonly parent: Window;
  readonly signal: AbortSignal;
}

const LABEL = 90;
const icon = (name: IconName, size: number) => new Icon(name).w(size).h(size).flexNone();
const row = (...of: Widget[]) => new Box().flexRow().items("center").gap(8).children(of);
const field = (label: string, value: Widget) =>
  new FormRow(`${label}:`, value, { labelWidth: LABEL, labelAlign: "left", align: "center" });
/** Under the fields, not under their labels. */
const tick = (label: string, on: boolean) => new Checkbox(label).checked(on).mL(LABEL + 8);

/** The thing itself, with what the sheet asks or tells under it. */
const about = (thing: NearbyThing, ...more: Widget[]) =>
  new Box()
    .flexCol()
    .gap(10)
    .w(320)
    .size(14)
    .children([
      row(icon(iconOf(thing), 32), new Text(thing.label).size(17).ellipsis().minW(0)).gap(12),
      ...more,
    ]);
const wrong = (text: string) => new Text(text).foreground(danger()).role("status");

export function showProperties(kind: NearbyKindId, thing: NearbyThing, on: On): void {
  const rows = propertiesOf(kind, thing).map(([label, value]) =>
    field(
      label,
      typeof value === "string"
        ? new Text(value).selectable().wrapAnywhere().grow().minW(0)
        : row(icon(value.icon, 18), new Text(value.says)),
    ),
  );
  customDialog({
    ...on,
    title: "Properties",
    body: about(thing, ...rows),
    okLabel: "Close",
    cancel: false,
  });
}

/** Asks how to join a network without a password: whether by itself from now
 *  on, or null for not at all. Off at first: anybody can offer another open
 *  network of its name. */
export async function askToJoin(thing: NearbyThing, on: On): Promise<boolean | null> {
  const byItself = new Checkbox("Join automatically");
  const dialog = customDialog({
    ...on,
    title: "Join Network",
    body: about(thing, byItself),
    okLabel: "Join",
  });
  return (await dialog.result()) === true ? byItself.isChecked() : null;
}

/** Tells why something failed; whether to try again. */
export async function tellWhy(thing: NearbyThing, why: string, on: On): Promise<boolean> {
  const again = thing.can.includes("connect");
  const dialog = customDialog({
    ...on,
    title: "Chooser",
    body: about(thing, wrong(why)),
    okLabel: again ? "Try Again" : "Close",
    cancel: again,
  });
  return (await dialog.result()) === true && again;
}

export interface Answer {
  readonly text: string;
  readonly byItself?: boolean;
}

/** What is typed into `input`, or null. */
async function typed(
  on: On,
  input: Input,
  options: { readonly title: string; readonly okLabel: string; readonly body: Widget },
): Promise<string | null> {
  const dialog = customDialog({ ...on, ...options, initialFocus: input, primaryEnabled: false });
  input.onInput((text) => {
    dialog.setPrimaryEnabled(text !== "");
  });
  return (await dialog.result()) === true ? input.getValue() : null;
}

async function askPassword(thing: NearbyThing, on: On): Promise<Answer | null> {
  const input = new Input().type("password").ariaLabel("Password").grow().minW(0);
  const show = tick("Show password", false).onChange((shown) => {
    input.type(shown ? "text" : "password");
  });
  // One that is kept stays as it was in this.
  const byItself = thing.known ? null : tick("Join automatically", true);
  const text = await typed(on, input, {
    title: "Join Network",
    okLabel: "Join",
    body: about(
      thing,
      ...(thing.why === null ? [] : [wrong(thing.why)]),
      field("Password", input),
      show,
      ...(byItself ? [byItself] : []),
    ),
  });
  return text === null ? null : { text, ...(byItself && { byItself: byItself.isChecked() }) };
}

async function askCode(thing: NearbyThing, digits: boolean, on: On): Promise<Answer | null> {
  const name = digits ? "Number" : "Code";
  const input = new Input().ariaLabel(name).grow().minW(0);
  const text = await typed(on, input, {
    title: `Enter ${name}`,
    okLabel: "Connect",
    body: about(thing, field(`Its ${name.toLowerCase()}`, input)),
  });
  return text === null ? null : { text };
}

/** Shows the code to type on the device itself, and how far that is. Nothing
 *  answers it but the device, so Return presses nothing here. */
async function showCode(
  thing: NearbyThing,
  code: string,
  done: ReadSignal<number>,
  on: On,
): Promise<null> {
  const digits = Array.from(code);
  const boxes = digits.map((digit) =>
    new Text(digit)
      .size(24)
      .lineHeight(1)
      .textAlign("center")
      .w(28)
      .padY(4)
      .border(accent(0.6))
      .background(Color.input),
  );
  const shown = row(...boxes)
    .gap(4)
    .role("status");
  shown.own(
    effect(() => {
      const count = done.get();
      for (const [i, box] of boxes.entries())
        box.background(i < count ? accent(0.25) : Color.input);
      shown.ariaLabel(`${digits.join(" ")}. ${String(count)} of ${String(digits.length)} typed.`);
    }),
  );
  await openDialog({
    ...on,
    mode: "custom",
    title: "Type Code",
    body: about(
      thing,
      new Text(`Type this on “${thing.label}”:`),
      row(shown, icon("px-key-return", 20)),
    ),
    okLabel: "Cancel",
    cancel: false,
    defaultButton: "none",
  });
  return null;
}

async function askWhether(
  title: string,
  body: Widget,
  yes: string,
  no: string,
  on: On,
): Promise<Answer | null> {
  const dialog = customDialog({
    ...on,
    title,
    body,
    okLabel: yes,
    cancelLabel: no,
    agree: [yes],
  });
  return (await dialog.result()) === true ? { text: "yes" } : null;
}

/** Asks what `thing` waits to be told; null is no. `now` is its question as it
 *  goes on. */
export function askQuestion(
  thing: NearbyThing,
  question: NearbyQuestion,
  now: ReadSignal<NearbyQuestion | null>,
  on: On,
): Promise<Answer | null> {
  switch (question.kind) {
    case "password":
      return askPassword(thing, on);
    case "code":
      return askCode(thing, question.digits, on);
    case "type-there": {
      const done = computed(() => {
        const asked = now.get();
        return asked?.kind === "type-there" ? asked.typed : 0;
      });
      return showCode(thing, question.code, done, on);
    }
    case "same-code":
      return askWhether(
        "Compare Codes",
        about(thing, new Text("Does it show this code?"), new Text(question.code).size(24)),
        "Yes",
        "No",
        on,
      );
    case "also-types":
      return askWhether(
        "New Keyboard",
        about(thing, new Text(`Allow “${thing.label}” to type on this computer?`)),
        "Allow",
        "Don't Allow",
        on,
      );
  }
}
