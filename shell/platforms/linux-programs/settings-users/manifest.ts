// The people of a computer the desktop runs itself.
export const manifest = {
  label: "Users",
  kind: "app",
  category: "setting",
  icon: "px-users",
  description: "Add and remove the people who use this computer, and change their passwords.",
  keywords: [
    "user",
    "users",
    "account",
    "password",
    "picture",
    "administrator",
    "family",
    "settings",
  ],
  help: "shell/platforms/linux-programs/settings-users/help.md",
  module: () => import("./index.ts"),
};
