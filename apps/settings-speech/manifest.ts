export const manifest = {
  label: "Speech",
  kind: "app",
  category: "setting", // lives in /System/Settings
  icon: "px-megaphone",
  description: "Choose the system voice, speaking rate, and talking alerts.",
  keywords: ["speech", "voice", "tts", "speak", "talk", "settings", "preferences", "alerts"],
  help: "js/apps/settings-speech/help.md",
  module: () => import("./index.ts"),
};
