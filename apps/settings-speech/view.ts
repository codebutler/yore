// Speech control panel view (sdk/gui toolkit, DOM-free) — modeled on the
// classic Mac OS "Speech" panel: an Options popup switching between the
// Voice page (voice picker + test button + rate slider) and the Talking
// Alerts page (phrase/text checkboxes + delay slider). All state persists
// through the sdk/system/speech/internal prefs (preferredVoice/preferredRate/alertPrefs);
// this window is a view onto them, so Text's Voice submenu and this panel
// stay in sync.

import { errorText } from "../../sdk/std/errors.ts";
import { notify } from "../../sdk/system/notify.ts";
import { signal, computed } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  Box,
  Button,
  Checkbox,
  Select,
  Slider,
  Icon,
  FormRow,
  foregroundColor as fg,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import {
  createVoice,
  DEFAULT_VOICE,
  preferredVoice,
  setPreferredVoice,
  preferredRate,
  setPreferredRate,
  RATE_MIN,
  RATE_MAX,
  voiceGroups,
  alertPhrases,
  alertPrefs,
  setAlertPrefs,
  type Voice,
} from "../../sdk/system/speech.ts";

const ALERT_PHRASES = alertPhrases();

const SAMPLE_SENTENCE = "This is the system voice. The quick brown fox jumps over the lazy dog.";
// The classic panel's discrete delay stops, as slider indexes.
const DELAY_STEPS = [0, 2, 5, 10, 30, 60];

const VOICE_GROUPS = voiceGroups();

// A voice's ORIGINAL demo phrase (the MacinTalk voices carry the classic
// Speech-panel texts in the registry); generic sample otherwise.
function demoFor(id: string): string {
  for (const g of VOICE_GROUPS) {
    for (const e of g.voices) if (e.id === id) return e.demo ?? SAMPLE_SENTENCE;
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
): { root: Window; disposeVoice(this: void): void } & Omit<SpeechView, "dispose"> {
  const mobile = isMobile();
  // ── state (mirrors the tts prefs; refresh() re-reads them) ──
  const page = signal<"voice" | "alerts">("voice");
  const engineId = signal(preferredVoice());
  const rate = signal(preferredRate());
  const alerts = signal(alertPrefs());

  function refresh(): void {
    engineId.set(preferredVoice());
    rate.set(preferredRate());
    alerts.set(alertPrefs());
  }

  // One voice for the panel's test buttons; disposed with the view.
  let voice: Voice | null = null;
  function testSpeak(text: string): void {
    if (!voice) voice = createVoice();
    voice.voice = engineId.get();
    voice.rate = rate.get();
    voice.unlock(); // button click = user gesture
    void voice.speak(text).catch((error: unknown) => {
      console.error("[speech] playback failed", error);
      notify(errorText(error), { title: "Speech failed" });
    });
  }

  function speakerButton(onClick: () => void): Button {
    // Square glyph button: zero out the Button face's padding/minW and
    // flex-center the icon (flexRow also centers vertically). size pins the
    // 1em px-icon at 16px.
    const dim = mobile ? 36 : 26;
    return new Button()
      .text("")
      .ariaLabel("Test speech")
      .minW(0)
      .w(dim)
      .h(dim)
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
      VOICE_GROUPS.flatMap(({ group, voices }) => [
        { header: group },
        ...voices.map((e) => ({
          value: e.id,
          label: e.short,
          trailingIcon: e.id === DEFAULT_VOICE ? "star-solid" : undefined,
        })),
      ]),
    )
      .grow()
      .minW(0)
      .bindValue(engineId)
      .onChange((id) => {
        engineId.set(id);
        setPreferredVoice(id);
      }),
    speakerButton(() => {
      testSpeak(demoFor(engineId.get()));
    }),
  ]);

  // Log-scaled track so 1× sits exactly at the center, under the "Default"
  // label: v ∈ [log2(min)·100, log2(max)·100] → rate = 2^(v/100).
  const rateSlider = new Slider({
    min: Math.log2(RATE_MIN) * 100,
    max: Math.log2(RATE_MAX) * 100,
    step: 5,
  })
    .wFull()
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
      .minW(0)
      .flexCol()
      .gap(2)
      .child(rateSlider)
      .child(
        new Box()
          .flexRow()
          .justify("between")
          .size(16)
          .opacity(0.65)
          .child(new Text().style("inline").text("Slower"))
          .child(new Text().style("inline").text("Default"))
          .child(new Text().style("inline").text("Faster")),
      ),
    { align: "start" },
  );

  const voicePage = new Box().flexCol().gap(12).child(voiceRow).child(rateRow);

  // ── Talking Alerts page ──
  const patchAlerts = (patch: Partial<ReturnType<typeof alertPrefs>>): void => {
    alerts.set(setAlertPrefs(patch));
  };

  const alertsIntro = new Text()
    .size(16)
    .opacity(0.75)
    .text(
      "The Talking Alerts option allows alerts to be announced by speaking a phrase and/or the alert text.",
    );

  const phraseSelect = new Select([
    { value: "random", label: "Random from the list" },
    ...ALERT_PHRASES.map((p: string) => ({ value: p, label: p })),
  ])
    .grow()
    .minW(0)
    .bindValue(computed(() => alerts.get().phrase))
    .onChange((v) => {
      patchAlerts({ phrase: v });
    });
  if (mobile) phraseSelect.wFull();

  const phraseRow = (mobile ? new Box().flexCol().gap(6) : new Box().flexRow().gap(8))
    .minW(0)
    .child(
      new Checkbox("Speak the phrase:")
        .flexNone()
        .bindChecked(computed(() => alerts.get().phraseOn))
        .onChange((on) => {
          patchAlerts({ phraseOn: on });
        }),
    )
    .child(phraseSelect);

  const textRow = new Checkbox("Speak the alert text")
    .bindChecked(computed(() => alerts.get().textOn))
    .onChange((on) => {
      patchAlerts({ textOn: on });
    });

  // Delay slider snaps to the classic stops (0 2 5 10 30 60) by driving a
  // step INDEX; the tick row labels each stop.
  const delayIndex = computed(() => {
    const d = alerts.get().delaySeconds;
    const i = DELAY_STEPS.findIndex((s) => s >= d);
    return i === -1 ? DELAY_STEPS.length - 1 : i;
  });
  const delaySlider = new Slider({ min: 0, max: DELAY_STEPS.length - 1, step: 1 })
    .wFull()
    .grow()
    .bindValue(delayIndex)
    .onInput((i) => {
      patchAlerts({ delaySeconds: DELAY_STEPS[i] ?? 0 });
    });

  const delayTicks = new Box()
    .flexRow()
    .justify("between")
    .size(16)
    .opacity(0.65)
    .children(DELAY_STEPS.map((s) => new Text().style("inline").text(String(s))));

  const delaySliderCol = new Box()
    .grow()
    .minW(0)
    .flexCol()
    .gap(2)
    .child(delaySlider)
    .child(delayTicks)
    .child(new Text().size(16).opacity(0.65).textAlign("center").text("Seconds"));

  const delaySpeaker = speakerButton(() => {
    const a = alerts.get();
    const parts: string[] = [];
    if (a.phraseOn) {
      if (a.phrase === "random") {
        const phrase = ALERT_PHRASES[0];
        if (phrase) parts.push(phrase);
      } else {
        parts.push(a.phrase);
      }
    }
    if (a.textOn || parts.length === 0) parts.push("This is a talking alert.");
    testSpeak(parts.join(" "));
  });

  const delayRow = mobile
    ? new Box()
        .flexCol()
        .gap(6)
        .minW(0)
        .child(new Text().text("Wait before speaking:"))
        .child(
          new Box()
            .flexRow()
            .items("start")
            .gap(8)
            .minW(0)
            .child(delaySliderCol)
            .child(delaySpeaker),
        )
    : new Box()
        .flexRow()
        .items("start")
        .gap(8)
        .child(new Text().flexNone().text("Wait before speaking:"))
        .child(delaySliderCol)
        .child(delaySpeaker);

  const alertsPage = new Box()
    .flexCol()
    .gap(12)
    .child(alertsIntro)
    .child(phraseRow)
    .child(textRow)
    .child(delayRow);

  // ── Options popup + page switch ──
  const optionsSelect = new Select([
    { value: "voice", label: "Voice" },
    { value: "alerts", label: "Talking Alerts" },
  ])
    .bindValue(computed(() => page.get()))
    .onChange((v) => {
      page.set(v === "alerts" ? "alerts" : "voice");
    });
  if (mobile) optionsSelect.grow().minW(0);
  else optionsSelect.w(180);

  const optionsRow = new Box()
    .flexRow()
    .gap(8)
    .minW(0)
    .child(new Text().flexNone().text("Options:"))
    .child(optionsSelect);

  voicePage.bindVisible(computed(() => page.get() === "voice"));
  alertsPage.bindVisible(computed(() => page.get() === "alerts"));

  const pages = new Box()
    .flexCol()
    .minW(0)
    .border(fg(0.2))
    .p(14)
    .minH(150)
    .child(voicePage)
    .child(alertsPage);

  const root = cx.window;
  root.title("Speech");
  root.gap(10).padY(12).padX(14).size(16).foreground(fg(0.9));
  if (mobile) {
    root.wFull().minW(0).scrollY();
  } else {
    // Wide enough for the Talking Alerts page (its intro copy wraps), so
    // switching Options pages doesn't resize the (shrink-to-fit, noResize)
    // window.
    root.minW(480).maxW(480);
  }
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
  const {
    handle: { refresh, stop, disposeVoice },
    dispose,
  } = mountView(window, (cx) => speechView(cx));
  return {
    refresh,
    stop,
    dispose: () => {
      disposeVoice();
      dispose();
    },
  };
}
