import { CREDITS } from "../../sdk/system/apps/credits.ts";

// Lazy: tray icon + windows are created on first launch. The startClosed
// window scaffolding in mount() is still used when the user opens it,
// it just doesn't run at boot anymore.
export const manifest = {
  label: "Amp",
  kind: "app",
  category: "media",
  icon: "px-audio-waveform",
  description: "Music player with library and playlists.",
  credits: [
    CREDITS.fluidSynth,
    CREDITS.jsSynthesizer,
    CREDITS.soundfontPlayer,
    CREDITS.tonejsMidi,
    CREDITS.generalUserGs,
    CREDITS.projectM,
  ],
  keywords: [
    "music",
    "audio",
    "player",
    "mp3",
    "songs",
    "library",
    "playlist",
    "itunes",
    "winamp",
    "spotify",
  ],
  opens: ["music"],
  help: "apps/amp/help.md",
  module: () => import("./index.ts"),
};
