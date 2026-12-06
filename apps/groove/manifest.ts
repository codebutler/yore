import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Groove",
  kind: "app",
  category: "media",
  icon: "px-keyboard-music",
  description: "MIDI song editor with a piano roll and General MIDI playback.",
  credits: [CREDITS.fluidSynth, CREDITS.jsSynthesizer, CREDITS.generalUserGs],
  opens: ["music"],
  openExts: ["mid", "midi", "rmi"],
  keywords: [
    "music",
    "midi",
    "piano roll",
    "drums",
    "sequencer",
    "beats",
    "audio",
    "synth",
    "studio",
  ],
  help: "apps/groove/help.md",
  module: () => import("./index.ts"),
};
