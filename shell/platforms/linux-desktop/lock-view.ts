// What a locked screen shows: the login's own dialog, with the user's name
// and the password. It hears no input itself and is never focused: lock.ts has
// every key and press, and asks here what is under the pointer. So the field
// and the ring round what has the keys are drawn from the lock's state.
import {
  accentColor as accent,
  Box,
  type Button,
  Color,
  computed,
  effect,
  foregroundColor as fg,
  signal,
  Text,
  type ReadSignal,
  windowColor,
  type Widget,
} from "../../../sdk/gui/toolkit.ts";
import { widgetKernel } from "../../../sdk/gui/internal/widget-kernel-access.ts";
import { focusRingOutline } from "../../../sdk/platform/renderer/focus-ring.ts";
import type { UiEnvironment } from "../../../sdk/platform/ui-environment.ts";
import { Z_LAYERS } from "../../../sdk/platform/z-bands.ts";
import {
  logOnButton,
  logOnName,
  logOnNote,
  logOnOk,
  logOnQuestion,
  logOnRow,
  openLogOnScreen,
} from "../log-on-screen.ts";
import { strangerRow } from "./stranger-view.ts";
import type { Stranger } from "./strangers.ts";
import { LOCK_STATE, type LockControl, type LockScreen, type LockState } from "./lock-state.ts";

/** More may be typed than are drawn: the field has an end. */
const DOTS = 32;

export function openLockScreen(
  environment: UiEnvironment,
  user: string,
  /** Keyboards that are not let in yet. */
  strangers: ReadSignal<readonly Stranger[]> = signal([]),
): LockScreen {
  const state = signal<LockState>(LOCK_STATE);
  const ringed = <T extends Widget>(widget: T, control: LockControl): T => {
    const has = computed(() => state.get().focus === control);
    widget.own(
      effect(() => {
        const kernel = widgetKernel(widget);
        kernel.paint({
          outline: has.get() ? focusRingOutline("inside", kernel.state.paint) : "none",
        });
      }),
    );
    return widget;
  };
  /** What is drawn, before the selection, in it and after it: as many as fit,
   *  with the caret among them. */
  const written = computed(() => {
    const { question, answer, typed, caret, selected } = state.get();
    const shown = question?.secret === false ? Array.from(answer) : Array.from("•".repeat(typed));
    const first = Math.max(0, caret - DOTS);
    const part = (from: number, to: number) =>
      shown.slice(Math.max(first, from), Math.min(first + DOTS, to)).join("");
    const [from, to] = selected;
    return {
      parts: [part(0, from), part(from, to), part(to, typed)] as const,
      caretFirst: caret === from,
    };
  });
  const isBusy = computed(() => state.get().mode === "checking");
  const text = (part: 0 | 1 | 2) => {
    const shown = computed(() => written.get().parts[part]);
    return new Text()
      .size(14)
      .letterSpacing(0.03)
      .pre()
      .flexNone()
      .bindText(shown)
      .bindVisible(computed(() => shown.get() !== ""));
  };
  // It takes no room, so what is typed stays where it is as it moves.
  const caret = (first: boolean) =>
    new Box()
      .w(6)
      .h(14)
      .mR(-6)
      .flexNone()
      .background(fg(0.5))
      .bindVisible(
        computed(
          () =>
            state.get().focus === "answer" && !isBusy.get() && written.get().caretFirst === first,
        ),
      );
  const field = ringed(
    new Box()
      .flexRow()
      .items("center")
      .h(24)
      .grow()
      .minW(0)
      .padX(6)
      .clip()
      .border(accent(0.4))
      .bindBackground(
        computed(() => (state.get().focus === "answer" ? windowColor() : Color.input)),
      ),
    "answer",
  )
    .bindAriaLabel(computed(() => state.get().question?.text ?? "Password"))
    .bindOpacity(computed(() => (isBusy.get() ? 0.6 : 1)))
    .children([text(0), caret(true), text(1).background(accent(0.3)), caret(false), text(2)]);
  // The dots are drawn, and no reader's business: how many there are neither.
  field.own(
    effect(() => {
      const isSecret = state.get().question?.secret !== false;
      widgetKernel(field).semantics({
        role: isSecret ? "textbox" : "group",
        protected: isSecret,
      });
    }),
  );
  const press = (button: Button, control: LockControl): Button => {
    ringed(button, control);
    const held = computed(() => state.get().pressed === control);
    return button.own(
      effect(() => {
        button.background(held.get() ? accent(0.3) : null);
      }),
    );
  };
  const sleep = press(logOnButton("Sleep"), "sleep").bindVisible(
    computed(() => state.get().canSleep),
  );
  const ok = press(logOnOk(), "ok");
  const hasLayouts = computed(() => state.get().keyboard !== null);
  // Pressed, it is the next one.
  const layout = press(logOnButton(""), "keyboard").bindText(
    computed(() => state.get().keyboard ?? ""),
  );
  const note = computed(() => {
    const { mode, message, capsLock } = state.get();
    if (mode === "checking") return { text: message || "Checking…", error: false };
    if (message) return { text: message, error: mode !== "waiting" };
    return { text: capsLock ? "Caps Lock is on." : "", error: false };
  });
  const controls: readonly (readonly [LockControl, ReadSignal<boolean>, Widget])[] = [
    ["answer", signal(true), field],
    ["keyboard", hasLayouts, layout],
    ["sleep", computed(() => state.get().canSleep), sleep],
    ["ok", signal(true), ok],
  ];
  const screen = openLogOnScreen(environment, {
    title: "Yore Is Locked",
    z: Z_LAYERS.lock,
    rows: [
      logOnRow("User name:", logOnName().text(user)),
      ...logOnQuestion(
        computed(() => state.get().question),
        field,
      ),
      logOnRow("Keyboard:", new Box().flexRow().grow().minW(0).child(layout)).bindVisible(
        hasLayouts,
      ),
      logOnNote(note),
      strangerRow(strangers),
    ],
    actions: [sleep],
    ok,
    active: computed(
      () => controls.find(([control]) => control === state.get().focus)?.[2] ?? null,
    ),
  });
  return {
    root: screen.root,
    show(next) {
      state.set(next);
    },
    control: (id) =>
      controls.find(([, shown, { id: its }]) => its === id && shown.get())?.[0] ?? null,
    at(x, y) {
      for (const [control, shown, widget] of controls) {
        if (!shown.get()) continue;
        const { left, top, width, height } = widget.measure();
        if (x >= left && x < left + width && y >= top && y < top + height) return control;
      }
      return null;
    },
    close() {
      screen.close();
    },
  };
}
