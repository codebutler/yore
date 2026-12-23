// What a locked screen shows: the time, whose computer it is, and a dot for
// each character typed. It hears no input itself: lock.ts has every key.
import {
  Box,
  Color,
  computed,
  foregroundColor as fg,
  accentColor as accent,
  Icon,
  signal,
  Surface,
  Text,
} from "../../../sdk/gui/toolkit.ts";
import type { UiEnvironment } from "../../../sdk/platform/ui-environment.ts";
import { Z_LAYERS } from "../../../sdk/platform/z-bands.ts";
import { onScreensChange, screens } from "../../../sdk/platform/screens.ts";
import { now } from "../../../sdk/std/time.ts";
import type { LockScreen, LockState } from "./lock.ts";

/** More are typed than are drawn: the field has an end. */
const DOTS = 24;

export function openLockScreen(environment: UiEnvironment, user: string): LockScreen {
  const state = signal<LockState>({ mode: "waiting", typed: 0, message: "", capsLock: false });
  const time = signal(new Date(now()));
  const clock = setInterval(() => {
    time.set(new Date(now()));
  }, 1000);
  const field = new Box()
    .flexRow()
    .items("center")
    .gap(4)
    .h(26)
    .w(300)
    .padX(8)
    .border(accent(0.5))
    .background(Color.input)
    .children([
      ...Array.from({ length: DOTS }, (_, at) =>
        new Box()
          .w(6)
          .h(6)
          .flexNone()
          .background(accent())
          .bindVisible(computed(() => at < state.get().typed)),
      ),
      new Box().w(8).h(16).flexNone().background(accent(0.7)),
    ]);
  const said = computed(() => {
    const { mode, message, capsLock } = state.get();
    if (mode === "checking") return message || "Checking…";
    return message || (capsLock ? "Caps Lock is on." : "Type your password, then press Enter.");
  });
  const panel = new Box()
    .absolute()
    .flexCol()
    .items("center")
    .justify("center")
    .gap(10)
    .children([
      new Text()
        .size(72)
        .lineHeight(1)
        .foreground(accent())
        .bindText(
          computed(() => time.get().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })),
        ),
      new Text()
        .size(18)
        .foreground(fg(0.6))
        .mB(28)
        .bindText(
          computed(() =>
            time.get().toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" }),
          ),
        ),
      new Box()
        .flexRow()
        .items("center")
        .gap(8)
        .children([new Icon("lock"), new Text(user).size(18)]),
      field,
      new Text()
        .foreground(fg(0.7))
        .bindText(said)
        .bindOpacity(computed(() => (state.get().mode === "checking" ? 0.6 : 1))),
    ]);
  const screen = new Surface({ shadow: false })
    .fixed()
    .left(0)
    .top(0)
    .right(0)
    .bottom(0)
    .z(Z_LAYERS.lock)
    .background(Color.background)
    .foreground(fg())
    .uiFont()
    .child(panel);
  const place = () => {
    const [main] = screens();
    if (main) panel.left(main.left).top(main.top).w(main.width).h(main.height);
  };
  place();
  const unplace = onScreensChange(place);
  screen.open(environment);
  return {
    show: (next) => {
      state.set(next);
    },
    close() {
      clearInterval(clock);
      unplace();
      screen.close();
    },
  };
}
