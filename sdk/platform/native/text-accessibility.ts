import type { SkiaWidgetRenderer } from "../renderer/skia-renderer.ts";
import type { NativeSkiaWindow, NativeTextAccessibility } from "./skia/objects.ts";
import { wholeText } from "./whole-text.ts";

type Renderer = Pick<
  SkiaWidgetRenderer,
  | "editingAccessibility"
  | "editingAccessibilityAction"
  | "editingAccessibilityFrame"
  | "editingAccessibilityRangeAt"
>;

/** Owns one OS publication lease. The peer cannot choose a new editor target
 * when a queued action's original snapshot has become stale. */
export function createNativeTextAccessibility(
  renderer: Renderer,
  window: Pick<
    NativeSkiaWindow,
    "textAccessibility" | "textAccessibilityGeometry" | "accessibilityWanted"
  >,
) {
  let token = 0;
  let published: ReturnType<Renderer["editingAccessibility"]> = null;
  let wire: NativeTextAccessibility | null = null;
  let reader = 0;
  let disposed = false;
  window.textAccessibilityGeometry(
    (lease, revision, start, end) => {
      if (disposed || !published || lease !== token || revision !== published.revision) return null;
      return renderer.editingAccessibilityFrame(published, start, end);
    },
    (lease, revision, x, y) => {
      if (disposed || !published || lease !== token || revision !== published.revision) return null;
      return renderer.editingAccessibilityRangeAt(published, x, y);
    },
  );
  return {
    update(focused: boolean): void {
      if (disposed) return;
      const wanted = window.accessibilityWanted();
      // One that has just begun has seen none of it.
      if (wanted !== reader) wire = null;
      reader = wanted;
      const next = focused && wanted ? renderer.editingAccessibility() : null;
      if (!next) {
        if (published) window.textAccessibility(null);
        published = null;
        wire = null;
        return;
      }
      const changedOwner = !published || next.session !== published.session;
      const nextToken = changedOwner ? token + 1 : token;
      if (!Number.isSafeInteger(nextToken)) throw new Error("Native accessibility token exhausted");
      const primary = next.selections[next.primarySelection];
      let selections: NativeTextAccessibility["selections"] = [
        ...(primary ? [primary] : []),
        ...next.selections.filter((_, index) => index !== next.primarySelection),
      ].map((range) => [range.anchor, range.focus] as const);
      const previousWire = wire;
      if (
        previousWire &&
        selections.length === previousWire.selections.length &&
        selections.every(
          (range, index) =>
            range[0] === previousWire.selections.at(index)?.[0] &&
            range[1] === previousWire.selections.at(index)?.[1],
        )
      )
        selections = previousWire.selections;
      const snapshot: NativeTextAccessibility = {
        lines: next.lines,
        selections,
        multiline: next.multiline,
        token: nextToken,
        revision: next.revision,
        label: wholeText(next.label),
        text:
          previousWire && next.text === published?.text ? previousWire.text : wholeText(next.text),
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
        !previousWire ||
        (Object.keys(snapshot) as (keyof NativeTextAccessibility)[]).some(
          (key) => snapshot[key] !== previousWire[key],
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
      const anchor = values[3];
      const focus = values[4];
      if (values[0] === 17 && anchor !== undefined && focus !== undefined)
        return renderer.editingAccessibilityAction(published, {
          type: "select",
          anchor,
          focus,
        });
      if (values[0] === 18)
        return renderer.editingAccessibilityAction(published, {
          type: "replace-selected-text",
          text,
        });
      if (values[0] === 19) {
        let ranges: unknown;
        try {
          ranges = JSON.parse(text);
        } catch (error) {
          if (error instanceof SyntaxError) return false;
          throw error;
        }
        if (
          !Array.isArray(ranges) ||
          !ranges.every(
            (range: unknown): range is { anchor: number; focus: number } =>
              range !== null &&
              typeof range === "object" &&
              "anchor" in range &&
              typeof range.anchor === "number" &&
              "focus" in range &&
              typeof range.focus === "number",
          )
        )
          return false;
        return renderer.editingAccessibilityAction(published, {
          type: "select-ranges",
          ranges,
          primary: 0,
        });
      }
      return false;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      published = null;
      wire = null;
      const errors: unknown[] = [];
      try {
        window.textAccessibilityGeometry(null);
      } catch (error) {
        errors.push(error);
      }
      try {
        window.textAccessibility(null);
      } catch (error) {
        errors.push(error);
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length) throw new AggregateError(errors, "Native accessibility retirement failed");
    },
  };
}
