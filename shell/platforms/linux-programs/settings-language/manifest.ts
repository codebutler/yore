// The Language settings of a computer the desktop runs itself.
export const manifest = {
  label: "Language",
  kind: "app",
  category: "setting",
  icon: "px-languages",
  description: "Choose the language of your programs, and how they write dates and numbers.",
  keywords: ["language", "locale", "region", "formats", "date", "number", "money", "settings"],
  help: "shell/platforms/linux-programs/settings-language/help.md",
  module: () => import("./index.ts"),
};
