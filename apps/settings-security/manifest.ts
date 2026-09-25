export const manifest = {
  label: "Security",
  kind: "app",
  category: "setting",
  icon: "px-shield",
  description: "Control which apps scripts are allowed to control.",
  keywords: [
    "security",
    "settings",
    "preferences",
    "permissions",
    "scripts",
    "scripting",
    "automation",
    "privacy",
  ],
  help: "js/apps/settings-security/help.md",
  module: () => import("./index.ts"),
};
