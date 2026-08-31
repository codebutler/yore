// B.U.T.L.E.R. Settings — retained controls for the cached utility window.
// Model, voice engine, tool calling, voice, and proactive preferences apply
// immediately; refresh() re-syncs the controls whenever the window is shown.

import {
  RWindow as Window,
  RBox as Box,
  RLabel as Label,
  RSelect as Select,
  RCheckbox as Checkbox,
  RButton as Button,
  RSpacer as Spacer,
  rWindow as bgWindow,
  type RSelectEntry as SelectEntry,
} from "../../../sdk/gui/toolkit.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { mountView } from "../../../sdk/gui/view.ts";

export interface ButlerSettingsState {
  model: string;
  tools: boolean;
  engine: string;
  voice: boolean;
  proactive: "off" | "tray" | "tips";
  proactiveVoice: boolean;
}

export interface ButlerSettingsOpts {
  modelOptions: SelectEntry[];
  engineOptions: SelectEntry[];
  proactiveOptions: SelectEntry[];
  onModel: (id: string) => void;
  onTools: (on: boolean) => void;
  onEngine: (id: string) => void;
  onVoice: (on: boolean) => void;
  onProactive: (mode: "off" | "tray" | "tips") => void;
  onProactiveVoice: (on: boolean) => void;
  onResetDismissed: () => void;
  onClose: () => void;
}

export interface ButlerSettingsHandle {
  root: Window;
  refresh(state: ButlerSettingsState): void;
  dispose(): void;
}

function settingsView(
  chrome: WindowChrome,
  opts: ButlerSettingsOpts,
): Omit<ButlerSettingsHandle, "dispose"> {
  const modelSel = new Select(opts.modelOptions).onChange((value) => opts.onModel(value));
  const modelRow = new Box().flexCol().gap(2).child(new Label("Model")).child(modelSel);

  const toolsBox = new Checkbox("Enable tool calling (recommended only on 3B+ models)").onChange(
    (value) => opts.onTools(value),
  );

  const engineSel = new Select(opts.engineOptions).onChange((value) => opts.onEngine(value));
  const engineRow = new Box().flexCol().gap(2).child(new Label("Voice")).child(engineSel);

  const voiceBox = new Checkbox("Enable voice").onChange((value) => opts.onVoice(value));

  const proactiveSel = new Select(opts.proactiveOptions).onChange((value) => {
    if (value === "off" || value === "tray" || value === "tips") opts.onProactive(value);
  });
  const proactiveRow = new Box()
    .flexCol()
    .gap(2)
    .child(new Label("Proactive tips"))
    .child(proactiveSel);
  const proactiveVoiceBox = new Checkbox("Speak proactive tips").onChange((value) =>
    opts.onProactiveVoice(value),
  );
  const resetDismissedBtn = new Button()
    .text("Reset dismissed tips")
    .onClick(opts.onResetDismissed);

  const doneBtn = new Button().text("Done").onClick(opts.onClose);
  const footer = new Box().flexRow().items("center").child(new Spacer()).child(doneBtn);

  const root = new Window(chrome)
    .flexCol()
    .gap(10)
    .padX(14)
    .padY(14)
    .bg(bgWindow())
    .child(modelRow)
    .child(toolsBox)
    .child(engineRow)
    .child(voiceBox)
    .child(proactiveRow)
    .child(proactiveVoiceBox)
    .child(resetDismissedBtn)
    .child(footer);

  return {
    root,
    refresh(state) {
      modelSel.value(state.model);
      toolsBox.checked(state.tools);
      engineSel.value(state.engine);
      voiceBox.checked(state.voice);
      proactiveSel.value(state.proactive);
      proactiveVoiceBox.checked(state.proactiveVoice);
    },
  };
}

export function buildButlerSettingsView(
  chrome: WindowChrome,
  opts: ButlerSettingsOpts,
): ButlerSettingsHandle {
  return mountView(chrome, () => settingsView(chrome, opts));
}
