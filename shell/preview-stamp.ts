import type { UiEnvironment } from "../sdk/gui/environment.ts";
// PR-preview desktop stamp — the Windows-beta "evaluation copy" watermark.
// The retained widget describes its content and its place on the desktop
// layer; each renderer realizes that placement.

import { PreviewStamp } from "../sdk/gui/desktop.ts";
import { desktopEnvironment } from "../sdk/system/environment/internal/ui-environment.ts";

// Preview metadata comes from a generated JSON file; retain its existing text
// normalization at the display boundary, including old numeric PR identifiers.
function metadataText(value: unknown): string {
  return String(value);
}

export async function initPreviewStamp(environment?: UiEnvironment) {
  let stamp: unknown;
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

  const rawCommit = "commit" in stamp ? stamp.commit : undefined;
  const rawPr = "pr" in stamp ? stamp.pr : undefined;
  const commit = rawCommit ? metadataText(rawCommit).slice(0, 8) : "";
  const label = `PR Preview${rawPr ? ` #${metadataText(rawPr)}` : ""} · Build ${commit || "unknown"}`;
  // Keep metadata normalization before cancellation, but never create a late
  // surface for a desktop that retired while the response was pending.
  if (environment?.disposed) return;
  const widget = new PreviewStamp(label);
  const target = environment ?? desktopEnvironment();
  if (target.disposed) {
    widget.dispose();
    return;
  }
  widget.open(target);
}
