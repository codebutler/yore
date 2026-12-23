// The Chooser: what the computer is connected to without a cable.
export const manifest = {
  label: "Chooser",
  kind: "app",
  category: "setting",
  icon: "px-link",
  description: "Choose a Wi-Fi network, headphones, speakers, a keyboard or a mouse.",
  keywords: [
    "bluetooth",
    "wi-fi",
    "wifi",
    "wireless",
    "network",
    "headphones",
    "speakers",
    "sound output",
    "keyboard",
    "mouse",
    "pair",
    "connect",
    "settings",
  ],
  help: "shell/platforms/linux-programs/chooser/help.md",
  // `chooser:sound` opens it there.
  schemes: ["chooser"],
  module: () => import("./index.ts"),
};
