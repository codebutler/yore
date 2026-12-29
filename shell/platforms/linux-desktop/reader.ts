// What a screen reader is told of the desktop, and what it does to it. Nothing
// behind a locked screen is there for it: `readable` is asked for all that
// goes out and for all that it asks. What it asked for on one side of the lock
// is not done on the other: it may have waited (`begin`).
import {
  AT_SPI_ACCESSIBILITY,
  createNativeAccessibilityTree,
  type NativeAccessibleSource,
} from "../../../sdk/platform/native/accessibility-tree.ts";
import { createNativeTextAccessibility } from "../../../sdk/platform/native/text-accessibility.ts";
import type { NativeSkiaEvent } from "../../../sdk/platform/native/skia/objects.ts";
import type { SkiaAccessibleRoot } from "../../../sdk/platform/renderer/skia-desktop-queries.ts";

/** While the screen is locked, the number of the only root that a screen
 *  reader may be told of, or null for none; else "all". */
export type Readable = number | null | "all";

/** What there is to read. */
export interface ReadableDesktop {
  roots(may: { readonly only?: number | null }): readonly SkiaAccessibleRoot[];
  revision(may: { readonly only?: number | null }): string;
  readonly frame: NativeAccessibleSource["frame"];
  readonly action: NativeAccessibleSource["action"];
}

/** Whether an event is something a screen reader did: an edit (17 to 19), a
 *  press or a focus. */
export const isOfReader = (kind: number) => kind >= 17 && kind <= 21;

export function createReader(options: {
  readonly desktop: ReadableDesktop;
  readonly editor: Parameters<typeof createNativeTextAccessibility>[0];
  readonly window: Parameters<typeof createNativeAccessibilityTree>[1] &
    Parameters<typeof createNativeTextAccessibility>[1];
  readonly readable: () => Readable;
}) {
  const { desktop, readable } = options;
  const may = () => {
    const only = readable();
    return only === "all" ? {} : { only };
  };
  const mayRead = (root: number) => {
    const only = readable();
    return only === "all" || only === root;
  };
  const tree = createNativeAccessibilityTree(
    {
      roots: () => desktop.roots(may()),
      revision: () => `${String(readable())};${desktop.revision(may())}`,
      frame: (root, widget) => (mayRead(root) ? desktop.frame(root, widget) : null),
      action(root, widget, action) {
        if (mayRead(root)) desktop.action(root, widget, action);
      },
    },
    options.window,
    AT_SPI_ACCESSIBILITY,
  );
  const editor = createNativeTextAccessibility(options.editor, options.window);
  let side = readable();
  let isLate = false;
  let lastFailure = "";
  /** What a reader cannot be told costs it that, never the desktop. */
  const tell = (update: () => void) => {
    try {
      update();
    } catch (error) {
      const failure = String(error);
      if (failure !== lastFailure)
        console.error("[linux-desktop] a screen reader was not told:", error);
      lastFailure = failure;
    }
  };
  return {
    /** Before the window's events are read, which are all that came until now:
     *  since the last time the screen may have been locked, or unlocked. */
    begin() {
      const now = readable();
      isLate = now !== side;
      side = now;
    },
    /** Whether the event came too late to be anybody's. */
    isLate: ({ values }: Pick<NativeSkiaEvent, "values">) => isLate && isOfReader(values[0] ?? 0),
    /** Does what a reader asks for; false: it is none of its events. */
    take({ values, text }: Pick<NativeSkiaEvent, "values" | "text">): boolean {
      const kind = values[0] ?? 0;
      if (!isOfReader(kind)) return false;
      if (kind === 20 || kind === 21) tree.event(kind, values[1] ?? 0, values[2] ?? 0);
      else if (readable() === "all") editor.event(values, text);
      return true;
    },
    /** Tells what is there now; `focused`: the desktop has the keyboard. */
    update(focused: boolean) {
      tell(() => {
        // The lock's own field is no editor: locked, there is none to tell of.
        editor.update(focused && readable() === "all");
      });
      tell(() => {
        tree.update();
      });
    },
    dispose() {
      editor.dispose();
      tree.dispose();
    },
  };
}
