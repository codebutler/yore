// Full browser/Bun desktop composition. A restricted host supplies its own
// services and shipped files to desktop-runtime-composition.ts instead.
import { createDesktopRuntime as composeDesktopRuntime } from "./desktop-runtime-composition.ts";
import type { DesktopRuntimeOptions as CompositionOptions } from "./desktop-runtime-composition.ts";
import { desktopHostServices } from "./desktop-host-services.ts";
import { DESKTOP_BACKGROUND_SERVICES } from "./background-services.ts";
import { DESKTOP_BOOT_SERVICES } from "./boot-services-full.ts";
import { SHIPPED_WRAP_PROJECTS } from "./bundled-wap-catalog.ts";

export { PLAIN_DESKTOP_PRESENTATION } from "./desktop-runtime-composition.ts";
export type { DesktopHostPlatform, DesktopPresentation } from "./desktop-runtime-composition.ts";
export type DesktopRuntimeOptions = Omit<
  CompositionOptions,
  "services" | "bundledWaps" | "backgroundServices" | "bootServices"
>;

export function createDesktopRuntime(options: DesktopRuntimeOptions) {
  return composeDesktopRuntime({
    ...options,
    bootServices: DESKTOP_BOOT_SERVICES,
    backgroundServices: DESKTOP_BACKGROUND_SERVICES,
    services: desktopHostServices(),
    bundledWaps: SHIPPED_WRAP_PROJECTS,
  });
}
