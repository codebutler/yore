// PR-preview desktop stamp — the Windows-beta "evaluation copy" watermark.
// The retained widget describes content and placement; the platform adapter
// owns desktop-layer insertion and the layout-subtree canvas fallback.

import { PreviewStamp } from "../sdk/gui/internal/widgets/preview-stamp.ts";
import { mountWidgetPreviewStamp } from "../sdk/platform/widget-preview-stamp.ts";
import { desktopEnvironment } from "../sdk/system/environment/internal/ui-environment.ts";

export async function initPreviewStamp() {
  let stamp;
  try {
    const res = await fetch(new URL("../preview-stamp.json", import.meta.url), {
      cache: "no-store",
    });
    if (!res.ok) return;
    stamp = await res.json();
  } catch {
    return;
  }
  if (!stamp || typeof stamp !== "object") return;

  const commit = stamp.commit ? String(stamp.commit).slice(0, 8) : "";
  const widget = new PreviewStamp(
    `PR Preview${stamp.pr ? ` #${stamp.pr}` : ""} · Build ${commit || "unknown"}`,
  );
  mountWidgetPreviewStamp(widget, desktopEnvironment());
}
