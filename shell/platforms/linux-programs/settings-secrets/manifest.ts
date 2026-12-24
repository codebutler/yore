// The passwords programs keep in the computer's keyring.
export const manifest = {
  label: "Secrets",
  kind: "app",
  category: "setting",
  icon: "px-lock",
  description: "See, copy and remove the passwords your programs saved.",
  keywords: ["password", "passwords", "secrets", "keyring", "wallet", "keychain", "lock", "login"],
  help: "shell/platforms/linux-programs/settings-secrets/help.md",
  module: () => import("./index.ts"),
};
