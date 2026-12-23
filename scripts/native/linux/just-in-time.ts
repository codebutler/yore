// What of Yore on Linux is not compiled ahead of time, and why.
//
// A program compiled ahead of time has no JIT: code it makes or loads as it
// runs is interpreted, and so is WebAssembly that is not in the program
// (build-program.ts). These apps are bundles the shared Bun runs with its JIT,
// as every app was before. Two kinds of them are here:
//
// - Those that make code, or are given it: compiling them ahead of time would
//   leave that code interpreted.
// - Engines that make none, but are large WebAssembly nothing else needs, some
//   with a script read from the disk. They could be compiled in, once each has
//   been measured that way.

/** Apps that are not compiled ahead of time. */
export const JUST_IN_TIME: Readonly<Record<string, string>> = {
  champagne: "translates the guest's x86 to WebAssembly as it runs",
  machines: "engines not measured compiled: the small Macs' (PCs run in the system's QEMU)",
  surf: "Gecko is WebAssembly from a disc installed later, and can compile a page's scripts",
  wasm4: "each game is a WebAssembly file the user opens",

  amp: "an engine not measured compiled: projectM, its visualizer",
  berrrywine: "an engine not measured compiled: an x86 interpreter",
  doom: "an engine not measured compiled, whose script is read from the disk",
  dosbox: "an engine not measured compiled, whose script is read from the disk",
  executor: "an engine not measured compiled: a 68k interpreter",
  flash: "an engine not measured compiled: Ruffle, whose script makes small functions",
  pumpkin: "an engine not measured compiled: Palm OS",
  retro: "engines not measured compiled: game consoles",
  scummvm: "an engine not measured compiled, whose script is read from the disk",
};

/** Engines those apps run, which others' code only names. */
const ENGINES = [
  "aftertalk",
  "basiliskii",
  "berrry-wine",
  "champagne",
  "doom",
  "dosbox",
  "emulatorjs",
  "executor",
  "minivmac",
  "projectm",
  "pumpkin",
  "qemu",
  "ruffle",
  "scummvm",
  "tinyemu",
  "unkernel",
  "v86",
];

/** Whether the WebAssembly at a repository path is left out of the program. */
export function interpretedWebAssembly(path: string): boolean {
  return ENGINES.some((engine) => path.startsWith(`vendor/${engine}/`));
}
