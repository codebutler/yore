// Full browser/Bun desktop composition. A restricted host supplies its own
// services and shipped files to desktop-runtime-composition.ts instead.
import { createDesktopRuntime as composeDesktopRuntime } from "./desktop-runtime-composition.ts";
import type { DesktopRuntimeOptions as CompositionOptions } from "./desktop-runtime-composition.ts";
import { desktopHostServices } from "./desktop-host-services.ts";
import { DESKTOP_BACKGROUND_SERVICES } from "./background-services.ts";
import { SHIPPED_WRAP_PROJECTS } from "./bundled-wap-catalog.ts";

export { PLAIN_DESKTOP_PRESENTATION } from "./desktop-runtime-composition.ts";
export type { DesktopHostPlatform, DesktopPresentation } from "./desktop-runtime-composition.ts";
export type DesktopRuntimeOptions = Omit<
  CompositionOptions,
  "services" | "bundledWaps" | "backgroundServices"
>;

export function createDesktopRuntime(options: DesktopRuntimeOptions) {
  return composeDesktopRuntime({
    ...options,
    backgroundServices: DESKTOP_BACKGROUND_SERVICES,
    services: desktopHostServices(),
    bundledWaps: SHIPPED_WRAP_PROJECTS,
  });
}
