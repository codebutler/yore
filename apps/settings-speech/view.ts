// Speech control panel view (sdk/gui toolkit, DOM-free) — modeled on the
// classic Mac OS "Speech" panel: an Options popup switching between the
// Voice page (voice picker + test button + rate slider) and the Talking
// Alerts page (phrase/text checkboxes + delay slider). All state persists
// through the sdk/system/speech/internal prefs (preferredEngine/preferredRate/alertPrefs);
// this window is a view onto them, so Text's Voice submenu and this panel
// stay in sync.

import { notify } from "../../sdk/system/notify.ts";
import { signal, computed } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  Box,
  Label,
  Span,
  Button,
  Checkbox,
  Select,
  Slider,
  Icon,
  FormRow,
  foregroundColor as fg,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import {
  createVoice,
  preferredEngine,
  setPreferredEngine,
  preferredRate,
  setPreferredRate,
  RATE_MIN,
  RATE_MAX,
} from "../../sdk/system/speech.ts";
import { groupedEngines, DEFAULT_ENGINE } from "../../sdk/system/speech/internal/voices/index.ts";
import {
  ALERT_PHRASES,
  alertPrefs,
  setAlertPrefs,
} from "../../sdk/system/speech/internal/alerts.ts";

const SAMPLE_SENTENCE = "This is the system voice. The quick brown fox jumps over the lazy dog.";
// The classic panel's discrete delay stops, as slider indexes.
const DELAY_STEPS = [0, 2, 5, 10, 30, 60];

interface EngineGroup {
  group: string;
  engines: ReadonlyArray<{ id: string; label: string; short: string; demo?: string }>;
}
const ENGINE_GROUPS = groupedEngines() as ReadonlyArray<EngineGroup>;

// A voice's ORIGINAL demo phrase (the MacinTalk voices carry the classic
// Speech-panel texts in the registry); generic sample otherwise.
function demoFor(id: string): string {
  for (const g of ENGINE_GROUPS) {
    for (const e of g.engines) if (e.id === id) return e.demo ?? SAMPLE_SENTENCE;
  }
  return SAMPLE_SENTENCE;
}

export interface SpeechView {
  refresh(): void;
  stop(): void;
  dispose(): void;
}

function speechView(
  cx: ViewCx,
): { root: Window; disposeVoice(): void } & Omit<SpeechView, "dispose"> {
  // ── state (mirrors the tts prefs; refresh() re-reads them) ──
  const page = signal<"voice" | "alerts">("voice");
  const engineId = signal(preferredEngine());
  const rate = signal(preferredRate());
  const alerts = signal(alertPrefs());

  function refresh(): void {
    engineId.set(preferredEngine());
    rate.set(preferredRate());
    alerts.set(alertPrefs());
  }

  // One voice for the panel's test buttons; disposed with the view.
  let voice: ReturnType<typeof createVoice> | null = null;
  function testSpeak(text: string): void {
    if (!voice) voice = createVoice();
    voice.setEngine(engineId.get());
    voice.setRate(rate.get());
    voice.unlock(); // button click = user gesture
    void voice.speak(text).catch((error) => {
      console.error("[speech] playback failed", error);
      notify(String(error), { title: "Speech failed" });
    });
  }

  function speakerButton(onClick: () => void): Button {
    // Square glyph button: zero out the Button face's padding/minW and
    // flex-center the icon (flexRow also centers vertically). size pins the
    // 1em px-icon at 16px.
    return new Button()
      .text("")
      .ariaLabel("Test speech")
      .minW(0)
      .w(26)
      .h(26)
      .padX(0)
      .padY(0)
      .flexRow()
      .justify("center")
      .size(16)
      .flexNone()
      .child(new Icon("volume-2"))
      .onClick(onClick);
  }

  // ── Voice page ──
  const voiceRow = new FormRow("Voice:", [
    // Grouped by family, rows show the short label — the header already
    // names the family, so no "MacinTalk — " prefix per row. The factory
    // default carries a right-aligned star.
    new Select(
      ENGINE_GROUPS.flatMap(({ group, engines }) => [
        { header: group },
        ...engines.map((e) => ({
          value: e.id,
          label: e.short,
          trailingIcon: e.id === DEFAULT_ENGINE ? "star-solid" : undefined,
        })),
      ]),
    )
      .grow()
      .bindValue(engineId)
      .onChange((id) => {
        engineId.set(id);
        setPreferredEngine(id);
      }),
    speakerButton(() => testSpeak(demoFor(engineId.get()))),
  ]);

  // Log-scaled track so 1× sits exactly at the center, under the "Default"
  // label: v ∈ [log2(min)·100, log2(max)·100] → rate = 2^(v/100).
  const rateSlider = new Slider({
    min: Math.log2(RATE_MIN) * 100,
    max: Math.log2(RATE_MAX) * 100,
    step: 5,
  })
    .grow()
    .bindValue(computed(() => Math.log2(rate.get()) * 100))
    .onInput((v) => {
      const r = 2 ** (v / 100);
      rate.set(r);
      setPreferredRate(r);
    });

  const rateRow = new FormRow(
    "Rate:",
    new Box()
      .grow()
      .flexCol()
      .gap(2)
      .child(rateSlider)
      .child(
        new Box()
          .flexRow()
          .justify("between")
          .size(16)
          .opacity(0.65)
          .child(new Span().text("Slower"))
          .child(new Span().text("Default"))
          .child(new Span().text("Faster")),
      ),
    { align: "start" },
  );

  const voicePage = new Box().flexCol().gap(12).child(voiceRow).child(rateRow);

  // ── Talking Alerts page ──
  const patchAlerts = (patch: Partial<ReturnType<typeof alertPrefs>>): void => {
    alerts.set(setAlertPrefs(patch));
  };

  const alertsIntro = new Label()
    .size(16)
    .opacity(0.75)
    .text(
      "The Talking Alerts option allows alerts to be announced by speaking a phrase and/or the alert text.",
    );

  const phraseRow = new Box()
    .flexRow()
    .gap(8)
    .child(
      new Checkbox("Speak the phrase:")
        .flexNone()
        .bindChecked(computed(() => alerts.get().phraseOn))
        .onChange((on) => patchAlerts({ phraseOn: on })),
    )
    .child(
      new Select([
        { value: "random", label: "Random from the list" },
        ...ALERT_PHRASES.map((p: string) => ({ value: p, label: p })),
      ])
        .grow()
        .bindValue(computed(() => alerts.get().phrase))
        .onChange((v) => patchAlerts({ phrase: v })),
    );

  const textRow = new Checkbox("Speak the alert text")
    .bindChecked(computed(() => alerts.get().textOn))
    .onChange((on) => patchAlerts({ textOn: on }));

  // Delay slider snaps to the classic stops (0 2 5 10 30 60) by driving a
  // step INDEX; the tick row labels each stop.
  const delayIndex = computed(() => {
    const d = alerts.get().delaySeconds;
    const i = DELAY_STEPS.findIndex((s) => s >= d);
    return i === -1 ? DELAY_STEPS.length - 1 : i;
  });
  const delaySlider = new Slider({ min: 0, max: DELAY_STEPS.length - 1, step: 1 })
    .grow()
    .bindValue(delayIndex)
    .onInput((i) => patchAlerts({ delaySeconds: DELAY_STEPS[i] ?? 0 }));

  const delayTicks = new Box()
    .flexRow()
    .justify("between")
    .size(16)
    .opacity(0.65)
    .children(DELAY_STEPS.map((s) => new Span().text(String(s))));

  const delayRow = new Box()
    .flexRow()
    .items("start")
    .gap(8)
    .child(new Label().flexNone().text("Wait before speaking:"))
    .child(
      new Box()
        .grow()
        .flexCol()
        .gap(2)
        .child(delaySlider)
        .child(delayTicks)
        .child(new Label().size(16).opacity(0.65).textAlign("center").text("Seconds")),
    )
    .child(
      speakerButton(() => {
        const a = alerts.get();
        const parts: string[] = [];
        if (a.phraseOn) parts.push(a.phrase === "random" ? ALERT_PHRASES[0] : a.phrase);
        if (a.textOn || parts.length === 0) parts.push("This is a talking alert.");
        testSpeak(parts.join(" "));
      }),
    );

  const alertsPage = new Box()
    .flexCol()
    .gap(12)
    .child(alertsIntro)
    .child(phraseRow)
    .child(textRow)
    .child(delayRow);

  // ── Options popup + page switch ──
  const optionsRow = new Box()
    .flexRow()
    .gap(8)
    .child(new Label().flexNone().text("Options:"))
    .child(
      new Select([
        { value: "voice", label: "Voice" },
        { value: "alerts", label: "Talking Alerts" },
      ])
        .w(180)
        .bindValue(computed(() => page.get()))
        .onChange((v) => page.set(v === "alerts" ? "alerts" : "voice")),
    );

  voicePage.bindVisible(computed(() => page.get() === "voice"));
  alertsPage.bindVisible(computed(() => page.get() === "alerts"));

  const pages = new Box()
    .flexCol()
    .border(fg(0.2))
    .p(14)
    .minH(150)
    .child(voicePage)
    .child(alertsPage);

  const root = cx.window;
  root.title("Speech");
  root
    .gap(10)
    .padY(12)
    .padX(14)
    .size(16)
    // Wide enough for the Talking Alerts page (its intro copy wraps), so
    // switching Options pages doesn't resize the (shrink-to-fit, noResize)
    // window.
    .minW(480)
    .maxW(480)
    .color(fg(0.9));
  root.child(optionsRow).child(pages);

  // Stop any test utterance (hide); disposeVoice drops the audio graph too
  // (quit). The voice is a non-widget resource, so the build wrapper folds
  // disposeVoice into the view's dispose.
  function stop(): void {
    voice?.stop();
  }
  function disposeVoice(): void {
    voice?.dispose();
    voice = null;
  }

  return { root, refresh, stop, disposeVoice };
}

export function buildSpeechView(window: Window): SpeechView {
  const { refresh, stop, disposeVoice, dispose } = mountView(window, (cx) => speechView(cx));
  return {
    refresh,
    stop,
    dispose: () => {
      disposeVoice();
      dispose();
    },
  };
}
