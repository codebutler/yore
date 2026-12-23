// The Chooser: what the computer is connected to without a cable, what it
// prints on, and the other computers it can reach.
export const manifest = {
  label: "Chooser",
  kind: "app",
  category: "setting",
  icon: "px-link",
  description:
    "Choose a Wi-Fi network, headphones, speakers, a keyboard, a mouse, a printer or another computer.",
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
    "printer",
    "printers",
    "add printer",
    "computers",
    "neighbors",
    "file server",
    "pair",
    "connect",
    "settings",
  ],
  help: "shell/platforms/linux-programs/chooser/help.md",
  // `chooser:sound` opens it there.
  schemes: ["chooser"],
  module: () => import("./index.ts"),
};
