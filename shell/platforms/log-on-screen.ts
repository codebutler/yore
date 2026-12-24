// The dialog that lets a user in, over the start-up curtain: the login
// screen's (linux-greeter/view.ts) and, with other rows, the lock screen's
// (linux-desktop/lock-view.ts). It is a screen of its own and no window: no
// window manager has it, so nothing moves, closes or covers it.
import type { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
import { onScreensChange, screens } from "../../sdk/platform/screens.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { systemLayer } from "../../sdk/gui/internal/system-layer.ts";
import { makeWindowFramePreview } from "../../sdk/gui/desktop.ts";
import {
  accentColor as accent,
  Box,
  Button,
  computed,
  dangerColor as danger,
  effect,
  foregroundColor as fg,
  Icon,
  inputColor,
  px,
  rgbColor as rgb,
  signal,
  Surface,
  Text,
  transparentColor as transparent,
  type ReadSignal,
  type Widget,
} from "../../sdk/gui/toolkit.ts";
import { now } from "../../sdk/std/time.ts";
import { curtainBackdrop } from "../boot-curtain.ts";
import { formatLocale } from "../../sdk/platform/format-locale.ts";
import { timeText } from "../../sdk/system/time-format.ts";

const LABEL_WIDTH = 96;

/** The login's window with its four rows and nothing else to say. Every
 *  window has the upper edge that one has in the middle of the screen, and
 *  grows downwards: a word under the password moves nothing that is there. */
export const LOG_ON_HEIGHT = 307;

/** The strip across the top: whose computer this is, and the time. */
function banner(time: ReadSignal<Date>): Widget {
  const white = rgb(255, 255, 255);
  const written = () => new Box().textShadow(rgb(0, 0, 0, 0.35), 1, 1);
  const big = () => new Text().size(22).lineHeight(1.15);
  const small = () => new Text().size(13).mT(2).opacity(0.85);
  return new Box()
    .relative()
    .linearGradient(135, [
      { color: accent(0.85), position: 0 },
      { color: accent(0.35), position: 100 },
    ])
    .border(accent(0.45))
    .children([
      new Box()
        .absolute()
        .inset(0)
        .noPointer()
        .repeatingLinearGradient(0, [
          { color: transparent(), position: px(0) },
          { color: transparent(), position: px(1) },
          { color: rgb(255, 255, 255, 0.04), position: px(1) },
          { color: rgb(255, 255, 255, 0.04), position: px(2) },
        ]),
      new Box()
        .relative()
        .z(1)
        .flexRow()
        .items("center")
        .gap(14)
        .padX(16)
        .padY(14)
        .foreground(white)
        .children([
          new Icon("computer").ariaHidden().w(48).h(48).flexNone(),
          written()
            .grow()
            .children([big().weight("bold").text("YoreOS"), small().text("SloperatingSystem")]),
          written()
            .textAlign("right")
            .children([
              big().bindText(computed(() => timeText(time.get().getTime()))),
              small().bindText(
                computed(() =>
                  time.get().toLocaleDateString(formatLocale(), {
                    weekday: "long",
                    month: "long",
                    day: "numeric",
                  }),
                ),
              ),
            ]),
        ]),
    ]);
}

/** One row of the dialog: what it is, then the field. */
export function logOnRow(label: ReadSignal<string> | string, field: Widget): Widget {
  const caption = new Text().size(16).w(LABEL_WIDTH).flexNone();
  if (typeof label === "string") caption.text(label);
  else caption.bindText(label);
  return new Box().flexRow().items("center").gap(8).minH(26).children([caption, field]);
}

/** The dialog's boxes are all as high as a text field, whatever they hold. */
export const logOnField = <T extends Widget>(field: T): T =>
  field.grow().minW(0).h(26).padY(3).lineHeight(px(18));

/** The frame of a field that is only drawn: one nobody types in here. */
export const logOnFrame = (): Box =>
  logOnField(new Box().flexRow().items("center").padX(6).clip())
    .border(accent(0.4))
    .background(inputColor())
    .size(14)
    .letterSpacing(0.03);

/** Whose login it is, where that cannot change. */
export const logOnName = (user: string): Box =>
  logOnFrame()
    .role("group")
    .ariaLabel("User name")
    .child(new Text().text(user).grow().minW(0).ellipsis());

/** Text of the system's own, which may be long: the field and OK stay on the
 *  screen. */
const tall = (text: Text): Box => new Box().grow().minW(0).maxH(160).scrollY().child(text);

/** More than fits beside a field stands over it. */
const LONG_QUESTION = 26;

/** The field with what the system asks for, in its words; null is the
 *  password. */
export function logOnQuestion(
  question: ReadSignal<{ readonly text: string } | null>,
  field: Widget,
): readonly Widget[] {
  const text = computed(() => question.get()?.text.trim() || "Password:");
  const isLong = computed(() => text.get().length > LONG_QUESTION);
  return [
    tall(new Text().size(16).preWrap().bindText(text)).growAuto().bindVisible(isLong),
    logOnRow(
      computed(() => (isLong.get() ? "Answer:" : text.get())),
      field,
    ),
  ];
}

/** The row under the password: what went wrong, or what is going on. */
export function logOnNote(
  note: ReadSignal<{ readonly text: string; readonly error: boolean }>,
): Widget {
  const text = computed(() => note.get().text);
  const said = new Text()
    .size(15)
    .preWrap()
    .bindText(text)
    .bindForeground(computed(() => (note.get().error ? danger() : fg(0.75))));
  widgetKernel(said).semantics({ role: "status", live: "polite" });
  return logOnRow("", tall(said)).bindVisible(computed(() => text.get() !== ""));
}

export const logOnButton = (label: string): Button => new Button(label).minW(0).flexNone();
export const logOnOk = (): Button => new Button("OK").dialog({ primary: true }).flexNone();

export interface LogOnScreen {
  /** The number of what is on the screens. */
  readonly root: number;
  /** Takes the dialog away and leaves the curtain. */
  hideDialog(): void;
  close(): void;
}

/** The dialog on a screen: no lower than its place, and as high as it has to
 *  be, up to the whole screen; what is over scrolls between the banner and the
 *  buttons. */
export function logOnPlace(options: {
  readonly title: string;
  readonly banner: Widget;
  readonly rows: readonly Widget[];
  readonly buttons: readonly Widget[];
}): {
  readonly place: Box;
  readonly dialog: Widget;
  readonly fit: (width: number, height: number) => void;
} {
  const body = new Box()
    .flexCol()
    .w(430)
    .size(17)
    .lineHeight(1.3)
    .children([
      options.banner.flexNone(),
      new Box()
        .flexCol()
        .minH(0)
        .scrollY()
        .gap(10)
        .padX(20)
        .padT(18)
        .padB(8)
        .children(options.rows.map((row) => row.flexNone())),
      new Box()
        .flexRow()
        .flexNone()
        .items("center")
        .gap(8)
        .padX(20)
        .padT(6)
        .padB(16)
        .children(options.buttons),
    ]);
  const dialog = makeWindowFramePreview(body)
    .look({ title: options.title, border: "dialog", close: false })
    .role("dialog")
    .ariaLabel(options.title);
  const above = new Box().minH(0).shrink();
  const place = new Box().absolute().flexCol().items("center").children([above, dialog]);
  return {
    place,
    dialog,
    fit(width, height) {
      const { top, bottom } = dialog.getInsets();
      body.maxH(height - top - bottom);
      above.h(Math.max(0, Math.floor((height - LOG_ON_HEIGHT) / 2)));
      place.w(width).h(height);
    },
  };
}

/** Puts the dialog up on the primary screen, over all of them. */
export function openLogOnScreen(
  environment: UiEnvironment,
  options: {
    readonly title: string;
    /** Where it is in the desktop's stack. */
    readonly z: number;
    readonly rows: readonly Widget[];
    /** What can be done with the computer: at the left. */
    readonly actions: readonly Widget[];
    readonly ok: Widget;
    /** Where the keyboard is, of a dialog that reads the keys itself: a screen
     *  reader is told of it. */
    readonly active?: ReadSignal<Widget | null>;
  },
): LogOnScreen {
  const time = signal(new Date(now()));
  const clock = setInterval(() => {
    time.set(new Date(now()));
  }, 1000);
  const { place, dialog, fit } = logOnPlace({
    title: options.title,
    banner: banner(time),
    rows: options.rows,
    buttons: [...options.actions, new Box().grow(), options.ok],
  });
  const { active } = options;
  if (active)
    dialog.own(
      effect(() => {
        widgetKernel(dialog).semantics({ activeDescendant: active.get()?.id });
      }),
    );
  const follow = () => {
    const [main] = screens();
    if (!main) return;
    place.left(main.left).top(main.top);
    fit(main.width, main.height);
  };
  follow();
  const unfollow = onScreensChange(follow);
  const screen = systemLayer(new Surface({ shadow: false }), options.z)
    .fixed()
    .left(0)
    .top(0)
    .right(0)
    .bottom(0)
    .foreground(fg(0.9))
    .uiFont()
    .children([curtainBackdrop(), place]);
  screen.open(environment);
  return {
    root: screen.id,
    hideDialog() {
      place.hidden(true);
    },
    close() {
      clearInterval(clock);
      unfollow();
      screen.close();
    },
  };
}
