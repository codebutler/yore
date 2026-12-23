// When the screen goes off and the computer sleeps. The desktop does it
// (shell/platforms/linux-desktop/rest.ts); this shows what is chosen.
import {
  computed,
  foregroundColor as fg,
  FormRow,
  Frame,
  Select,
  signal,
  Text,
  type Window,
} from "../../../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../../../sdk/gui/view.ts";
import { screenHoldersHost, type ScreenHolder } from "../../../../sdk/platform/screen-holders.ts";
import { sayEach } from "../../linux-desktop/say-each.ts";
import {
  onPowerSettingsChange,
  powerSettings,
  setPowerSettings,
  type PowerSettings,
} from "../../../../sdk/system/power.ts";

const sayHolders = (holders: readonly ScreenHolder[]) => [
  ...new Set(holders.map(({ who, why }) => (why ? `${who}: ${why}` : who || "A program"))),
];

const NEVER = "never";
const MINUTES = [1, 2, 5, 10, 15, 30, 60];

const wait = (minutes: number) =>
  minutes === 60 ? "1 hour" : `${String(minutes)} minute${minutes === 1 ? "" : "s"}`;

/** The waits offered, and the one that is set when it is none of them. */
function waits(seconds: number | null) {
  const minutes = seconds === null ? null : seconds / 60;
  const all =
    minutes === null || MINUTES.includes(minutes)
      ? MINUTES
      : [...MINUTES, minutes].sort((a, b) => a - b);
  return [
    ...all.map((each) => ({ value: String(each * 60), label: wait(Number(each.toFixed(1))) })),
    { value: NEVER, label: "Never" },
  ];
}

export function buildPowerView(win: Window): { dispose(): void } {
  const { dispose } = mountView(win, powerView);
  return { dispose };
}

function powerView(cx: ViewCx): { root: Window } {
  const settings = signal(powerSettings());
  onCleanup(
    onPowerSettingsChange(() => {
      settings.set(powerSettings());
    }),
  );
  const holders = signal<readonly ScreenHolder[]>([]);
  const host = screenHoldersHost();
  if (host) {
    const read = () => {
      host.read().then(
        (now) => {
          holders.set(now);
        },
        () => {
          // Another desktop: it does not say.
          holders.set([]);
        },
      );
    };
    onCleanup(host.subscribe(read));
    read();
  }
  const held = computed(() => holders.get().length > 0);
  const choice = (label: string, key: keyof PowerSettings) => {
    const now = computed(() => settings.get()[key]);
    return new FormRow(
      label,
      new Select()
        .w(140)
        .ariaLabel(label)
        .bindEntries(computed(() => waits(now.get())))
        .bindValue(computed(() => String(now.get() ?? NEVER)))
        .onChange((value) => {
          setPowerSettings({ [key]: value === NEVER ? null : Number(value) });
          settings.set(powerSettings());
        }),
      { labelWidth: 170, gap: 8, labelAlign: "left" },
    );
  };
  const note = (text: string) =>
    new Text(text).size(14).foreground(fg(0.65)).lineHeight(1.3).w(330);
  return {
    root: cx.window
      .title("Power")
      .flexCol()
      .gap(12)
      .p(12)
      .child(
        new Frame()
          .section("monitor", "Screen")
          .child(choice("Turn the screen off after", "screenOffSec").p(8).padB(0))
          .child(
            note(
              "Not while a film plays. A screen that has been off for a minute is locked, unless " +
                "Screen Saver says not to ask for the password.",
            ).p(8),
          )
          .child(
            new Text()
              .size(14)
              .lineHeight(1.3)
              .w(330)
              .preWrap()
              .p(8)
              .padT(0)
              .bindVisible(held)
              .bindText(computed(() => `Kept on now by:\n${sayEach(sayHolders(holders.get()))}`)),
          ),
      )
      .child(
        new Frame()
          .section("battery-medium", "On battery")
          .child(choice("Go to sleep after", "batterySleepSec").p(8).padB(0))
          .child(
            note("Programs stay open while the computer sleeps. Any of them may keep it awake.").p(
              8,
            ),
          ),
      ),
  };
}
