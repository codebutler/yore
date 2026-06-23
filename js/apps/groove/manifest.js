export const manifest = {
  label: "Groove",
  kind: "app",
  category: "media",
  icon: "px-keyboard-music",
  description: "Drum-machine step sequencer.",
  keywords: ["music", "drums", "drum machine", "sequencer", "beats", "audio", "synth", "studio"],
  help: "js/apps/groove/help.md",
  module: () => import("./index.js"),
};
