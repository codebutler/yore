// Browser KeyboardEvent.code → Mac virtual key code (ADB/MKC scan codes), for
// programs that feed a classic or Mac OS X guest real key codes (Executor,
// Champagne, Machines' Mac emulators).

export { toMacKeyCode } from "./internal/keymap.ts";
