// What plays and what listens, and how loud each is. The sound server keeps
// all of it (sdk/platform/native/linux/sound.ts); this shows and changes it.
import {
  Box,
  Button,
  computed,
  each,
  foregroundColor as fg,
  Frame,
  Icon,
  Select,
  signal,
  Slider,
  Text,
  type Widget,
  type Window,
} from "../../../../sdk/gui/toolkit.ts";
import type { ReadSignal } from "../../../../sdk/std/signal.ts";
import { mountView, onCleanup, type ViewCx } from "../../../../sdk/gui/view.ts";
import {
  systemSoundHost,
  type SoundDevice,
  type SoundLevel,
  type SoundPart,
} from "../../../../sdk/platform/system-sound.ts";
import { alertDialog } from "../../../../sdk/system/dialog.ts";
import { dispatchUrl } from "../../../../sdk/system/urls.ts";
import { plainName } from "../../../../sdk/std/plain-name.ts";
import { note, range, row, rows } from "../panel-parts.ts";

const SILENT: SoundLevel = { volume: 0, muted: true, balance: null };

/** How long the sound may take to answer. */
const ANSWER_MS = 3000;

type Device = ReadSignal<SoundDevice | undefined>;

export function buildSoundView(win: Window): { dispose(): void } {
  const { dispose } = mountView(win, soundView);
  return { dispose };
}

function soundView(cx: ViewCx): { root: Window } {
  const host = systemSoundHost();
  const devices = signal(host?.devices() ?? null);
  if (host)
    onCleanup(
      host.subscribeDevices(() => {
        devices.set(host.devices());
      }),
    );
  // Null is the sound's silence, and also the time before its first word.
  const waited = signal(false);
  const wait = setTimeout(() => {
    waited.set(true);
  }, ANSWER_MS);
  onCleanup(() => {
    clearTimeout(wait);
  });
  const isThere = computed(() => devices.get() !== null);
  const isMissing = computed(() => waited.get() && !isThere.get());
  const outputs = computed(() => devices.get()?.outputs ?? []);
  const inputs = computed(() => devices.get()?.inputs ?? []);
  const programs = computed(() => devices.get()?.programs ?? []);
  const output = computed(() => outputs.get().find((one) => one.chosen));
  const input = computed(() => inputs.get().find((one) => one.chosen));

  // Speakers and headphones are picked in the Chooser, which has no microphones.
  const microphones = new Select()
    .grow()
    .minW(0)
    .ariaLabel("Microphone")
    .bindEntries(
      computed(() => inputs.get().map((one) => ({ value: one.id, label: plainName(one.label) }))),
    )
    .bindValue(computed(() => input.get()?.id ?? ""))
    .onChange((id) => {
      host?.chooseInput(id).catch((error: unknown) => {
        void alertDialog(error instanceof Error ? error.message : String(error), {
          title: "Sound",
          parent: cx.window,
        });
      });
    });

  /** How loud a part is, and the button that silences it. */
  const loudness = (
    name: string,
    glyphs: { readonly on: string; readonly off: string },
    level: ReadSignal<SoundLevel>,
    part: () => SoundPart | null,
  ): Widget => {
    const change = (what: Partial<SoundLevel>) => {
      const of = part();
      if (of) host?.setLevel(of, what);
    };
    const muted = computed(() => level.get().muted);
    return new Box()
      .flexRow()
      .items("center")
      .gap(6)
      .grow()
      .minW(0)
      .child(
        new Button()
          .look("tool")
          .ariaLabel(`Mute ${name}`)
          .tooltip("Mute")
          .child(
            new Icon(glyphs.on).bindIconName(computed(() => glyphs[muted.get() ? "off" : "on"])),
          )
          .bindSelected(muted)
          .onClick(() => {
            change({ muted: !muted.get() });
          }),
      )
      .child(
        new Slider({ min: 0, max: 1, step: 0.01 })
          .grow()
          .minW(0)
          .ariaLabel(`Volume of ${name}`)
          .bindValue(computed(() => level.get().volume))
          .onInput((volume) => {
            change({ volume, ...(muted.get() && volume > 0 ? { muted: false } : {}) });
          }),
      )
      .child(
        new Text()
          .size(14)
          .foreground(fg(0.65))
          .w(34)
          .textAlign("right")
          .flexNone()
          .bindText(computed(() => `${String(Math.round(level.get().volume * 100))}%`)),
      );
  };
  const PLAYS = { on: "volume-2", off: "volume-x" };
  const levelOf = (chosen: Device) => computed(() => chosen.get()?.level ?? SILENT);
  const partOf = (kind: "output" | "input", chosen: Device) => (): SoundPart | null => {
    const device = chosen.get();
    return device ? { kind, id: device.id } : null;
  };
  const outputPart = partOf("output", output);

  const testing = signal(false);
  const test = () => {
    const device = output.get();
    if (!host || !device) return;
    testing.set(true);
    void host.playTest(device.id).finally(() => {
      testing.set(false);
    });
  };

  const programRows = each(
    computed(() => programs.get().map(({ id }) => id)),
    (id) => {
      const program = computed(() => programs.get().find((one) => one.id === id));
      return new Box()
        .flexRow()
        .items("center")
        .gap(8)
        .child(
          new Text()
            .size(14)
            .w(150)
            .flexNone()
            .nowrap()
            .ellipsis()
            .bindText(
              computed(() => {
                const now = program.get();
                return now ? plainName([now.label, now.plays].filter(Boolean).join(": ")) : "";
              }),
            ),
        )
        .child(
          loudness(
            program.get()?.label ?? "the program",
            PLAYS,
            computed(() => program.get()?.level ?? SILENT),
            () => ({ kind: "program", id }),
          ),
        );
    },
    new Box().flexCol().gap(4).maxH(132).scrollY(),
  ).bindVisible(computed(() => programs.get().length > 0));

  const shows = computed(() => !isMissing.get());
  const listens = computed(() => inputs.get().length > 0);
  return {
    root: cx.window
      .title("Sound")
      .flexCol()
      .gap(12)
      .p(12)
      .child(note("Sound isn't working. Try restarting the computer.").bindVisible(isMissing))
      .child(
        new Frame()
          .section("speaker", "Speakers")
          .bindVisible(shows)
          .child(
            rows(
              row(
                "Device",
                new Text()
                  .grow()
                  .minW(0)
                  .nowrap()
                  .ellipsis()
                  .bindText(computed(() => plainName(output.get()?.label ?? "None"))),
                new Button("Chooser…").onClick(() => void dispatchUrl("chooser:sound")),
              ),
              row("Volume", loudness("the output", PLAYS, levelOf(output), outputPart)),
              range({
                label: "Balance",
                from: "Left",
                to: "Right",
                min: -1,
                max: 1,
                step: 0.1,
                live: true,
                value: computed(() => output.get()?.level.balance ?? 0),
                change: (balance) => {
                  const part = outputPart();
                  if (part) host?.setLevel(part, { balance });
                },
              }).bindVisible(computed(() => typeof output.get()?.level.balance === "number")),
              new Box()
                .flexRow()
                .items("center")
                .gap(8)
                .child(
                  new Button("Test")
                    .bindEnabled(computed(() => !testing.get() && output.get() !== undefined))
                    .onClick(test),
                )
                .child(
                  new Text("A note at the left, then one at the right.")
                    .size(14)
                    .foreground(fg(0.65)),
                ),
            ),
          ),
      )
      .child(
        new Frame()
          .section("mic", "Microphone")
          .bindVisible(shows)
          .child(
            rows(
              row("Device", microphones),
              row(
                "Volume",
                loudness(
                  "the microphone",
                  { on: "mic", off: "mic-off" },
                  levelOf(input),
                  partOf("input", input),
                ),
              ),
            ).bindVisible(listens),
          )
          .child(
            rows(note("There is no microphone.")).bindVisible(
              computed(() => isThere.get() && !listens.get()),
            ),
          ),
      )
      .child(
        new Frame()
          .section("app", "Programs")
          .bindVisible(shows)
          .child(
            rows(
              programRows,
              note("Nothing plays now.").bindVisible(
                computed(() => isThere.get() && programs.get().length === 0),
              ),
            ),
          ),
      ),
  };
}
