import { SPEECH_CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Speech",
  kind: "app",
  category: "setting", // lives in /System/Settings
  icon: "px-megaphone",
  description: "Choose the system voice, speaking rate, and talking alerts.",
  credits: SPEECH_CREDITS,
  keywords: ["speech", "voice", "tts", "speak", "talk", "settings", "preferences", "alerts"],
  help: "apps/settings-speech/help.md",
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
};
