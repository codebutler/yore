// DOSBox — DOSBox compiled to wasm (js-dos 6.22, vendored under
// vendor/dosbox/). Single windowed app: boots straight to a C:\> prompt
// on a virtual disk. engine.js owns the wasm + canvas binding; this
// manifest is pure data so importing it at boot stays cheap.
export const manifest = {
  label: "DOSBox",
  kind: "app",
  category: "game",
  icon: "px-computer",
  description: "DOS prompt — DOSBox (MS-DOS emulator) compiled to WebAssembly.",
  keywords: ["dos", "dosbox", "ms-dos", "emulator", "prompt", "retro", "command", "game"],
  module: () => import("./index.js"),
};
