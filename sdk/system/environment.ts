// The desktop's environment, for programs: the selected UI environment a
// standalone surface mounts into, whether the device is mobile, and the boot
// flags a program may read. Implementation lives under environment/internal/.

export { isMobile, isTouch } from "./environment/internal/mobile.ts";
export { desktopEnvironment } from "./environment/internal/ui-environment.ts";
export { saverOptedOut } from "./environment/internal/boot-flags.ts";
