// Full browser/Bun desktop composition. A restricted host supplies its own
// services and shipped files to platforms/yoreos.ts instead.
import { createDesktopRuntime as composeDesktopRuntime } from "./platforms/yoreos.ts";
import type { DesktopRuntimeOptions as CompositionOptions } from "./platforms/yoreos.ts";
import { desktopHostServices } from "./desktop-host-services.ts";
import { DESKTOP_BACKGROUND_SERVICES } from "./background-services.ts";
import { DESKTOP_BOOT_SERVICES } from "./boot-services-full.ts";
import { bindWebEngines } from "./platforms/engines/all.ts";
import { SHIPPED_WRAP_PROJECTS } from "./bundled-wap-catalog.ts";

export { PLAIN_DESKTOP_PRESENTATION } from "./platforms/yoreos.ts";
export type { DesktopHostPlatform, DesktopPresentation } from "./platforms/yoreos.ts";
export type DesktopRuntimeOptions = Omit<
  CompositionOptions,
  "services" | "bundledWaps" | "bindEngines" | "backgroundServices" | "bootServices"
>;

export function createDesktopRuntime(options: DesktopRuntimeOptions) {
  return composeDesktopRuntime({
    ...options,
    bootServices: DESKTOP_BOOT_SERVICES,
    backgroundServices: DESKTOP_BACKGROUND_SERVICES,
    services: desktopHostServices(),
    bundledWaps: SHIPPED_WRAP_PROJECTS,
    bindEngines: bindWebEngines,
  });
}
