// The full desktop offers every engine; narrower hosts compose their own set.
import { composeDesktopHostServices } from "./desktop-host-service-composition.ts";
import { DESKTOP_ENGINES, DESKTOP_WEB_CONTENT } from "./engines.ts";

export function desktopHostServices() {
  return composeDesktopHostServices({
    engine: (kind) => DESKTOP_ENGINES.get(kind) ?? null,
    webContent: () => DESKTOP_WEB_CONTENT,
  });
}
