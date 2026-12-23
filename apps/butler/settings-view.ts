// B.U.T.L.E.R. Settings — retained controls for the cached utility window.
// Model, voice engine, tool calling, voice, and proactive preferences apply
// immediately; refresh() re-syncs the controls whenever the window is shown.

import {
  Box,
  Select,
  Checkbox,
  Button,
  Spacer,
  windowColor as bgWindow,
  type SelectEntry,
  Text,
} from "../../sdk/gui/toolkit.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type MountedView } from "../../sdk/gui/view.ts";

export interface ButlerSettingsState {
  /** The models there are now. */
  models: SelectEntry[];
  model: string;
  tools: boolean;
  engine: string;
  voice: boolean;
  /** Whether there can be proactive tips on this desktop. */
  tips: boolean;
  proactive: "off" | "tray" | "tips";
  proactiveVoice: boolean;
}

export interface ButlerSettingsOpts {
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

export type ButlerSettingsHandle = MountedView<ButlerSettingsViewControls>;

interface ButlerSettingsViewControls {
  root: Window;
  refresh(state: ButlerSettingsState): void;
}

function settingsView(window: Window, opts: ButlerSettingsOpts): ButlerSettingsViewControls {
  const modelSel = new Select([]).onChange((value) => {
    opts.onModel(value);
  });
  const modelRow = new Box().flexCol().gap(2).child(new Text("Model")).child(modelSel);

  const toolsBox = new Checkbox("Enable tool calling (recommended only on 3B+ models)").onChange(
    (value) => {
      opts.onTools(value);
    },
  );

  const engineSel = new Select(opts.engineOptions).onChange((value) => {
    opts.onEngine(value);
  });
  const engineRow = new Box().flexCol().gap(2).child(new Text("Voice")).child(engineSel);

  const voiceBox = new Checkbox("Enable voice").onChange((value) => {
    opts.onVoice(value);
  });

  const proactiveSel = new Select(opts.proactiveOptions).onChange((value) => {
    if (value === "off" || value === "tray" || value === "tips") opts.onProactive(value);
  });
  const proactiveRow = new Box()
    .flexCol()
    .gap(2)
    .child(new Text("Proactive tips"))
    .child(proactiveSel);
  const proactiveVoiceBox = new Checkbox("Speak proactive tips").onChange((value) => {
    opts.onProactiveVoice(value);
  });
  const resetDismissedBtn = new Button()
    .text("Reset dismissed tips")
    .onClick(opts.onResetDismissed);

  const doneBtn = new Button().text("Done").onClick(opts.onClose);
  const footer = new Box().flexRow().items("center").child(new Spacer()).child(doneBtn);

  const root = window;
  root.flexCol().gap(10).padX(14).padY(14).background(bgWindow());
  root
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
      modelSel.entries(state.models).value(state.model);
      toolsBox.checked(state.tools);
      engineSel.value(state.engine);
      voiceBox.checked(state.voice);
      for (const row of [proactiveRow, proactiveVoiceBox, resetDismissedBtn])
        row.hidden(!state.tips);
      proactiveSel.value(state.proactive);
      proactiveVoiceBox.checked(state.proactiveVoice);
    },
  };
}

export function buildButlerSettingsView(
  window: Window,
  opts: ButlerSettingsOpts,
): ButlerSettingsHandle {
  return mountView(window, () => settingsView(window, opts));
}
