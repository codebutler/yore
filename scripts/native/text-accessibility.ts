import type { SkiaWidgetRenderer } from "../../sdk/platform/renderer/skia-renderer.ts";
import type {
  NativeSkiaWindow,
  NativeTextAccessibility,
} from "../../sdk/platform/native/skia/ffi.ts";

type Renderer = Pick<SkiaWidgetRenderer, "editingAccessibility" | "editingAccessibilityAction">;

/** Owns one OS publication lease. The peer cannot choose a new editor target
 * when a queued action's original snapshot has become stale. */
export function createNativeTextAccessibility(
  renderer: Renderer,
  window: Pick<NativeSkiaWindow, "textAccessibility">,
) {
  let token = 0;
  let published: ReturnType<Renderer["editingAccessibility"]> = null;
  let wire: NativeTextAccessibility | null = null;
  let disposed = false;
  return {
    update(focused: boolean): void {
      if (disposed) return;
      const next = focused ? renderer.editingAccessibility() : null;
      if (!next) {
        if (published) window.textAccessibility(null);
        published = null;
        wire = null;
        return;
      }
      const changedOwner =
        !published || next.session !== published.session || next.field !== published.field;
      const nextToken = changedOwner ? token + 1 : token;
      if (!Number.isSafeInteger(nextToken)) throw new Error("Native accessibility token exhausted");
      const snapshot: NativeTextAccessibility = {
        multiline: next.multiline,
        token: nextToken,
        revision: next.revision,
        label: next.label,
        text: next.text,
        anchor: next.selection.anchor,
        focus: next.selection.focus,
        left: next.bounds.left,
        top: next.bounds.top,
        width: next.bounds.width,
        height: next.bounds.height,
        readOnly: next.readOnly,
        protected: next.protected,
        composing: next.composing,
      };
      if (
        !wire ||
        (Object.keys(snapshot) as (keyof NativeTextAccessibility)[]).some(
          (key) => snapshot[key] !== wire![key],
        )
      )
        window.textAccessibility(snapshot);
      token = nextToken;
      published = next;
      wire = snapshot;
    },
    event(values: Float64Array, text: string): boolean {
      if (disposed || !published || values[1] !== token || values[2] !== published.revision)
        return false;
      if (values[0] === 17)
        return renderer.editingAccessibilityAction(published, {
          type: "select",
          anchor: values[3],
          focus: values[4],
        });
      if (values[0] === 18)
        return renderer.editingAccessibilityAction(published, {
          type: "replace-selected-text",
          text,
        });
      return false;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      published = null;
      wire = null;
      window.textAccessibility(null);
    },
  };
}
