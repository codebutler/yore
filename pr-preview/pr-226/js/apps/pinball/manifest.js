export const manifest = {
  label: "Pinball",
  kind: "app",
  category: "game-beta",
  icon: "px-zap",
  description: "Pinball arcade game.",
  keywords: ["pinball", "arcade", "flippers", "ball", "game"],
  module: () => import("./index.js"),
};
