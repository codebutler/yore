// Publishes an accessibility tree to one native window and carries the screen
// reader's actions back: to VoiceOver on macOS, over AT-SPI on Linux
// (yore-native/src/linux/accessibility.rs). The tree is the shared derivation
// (sdk/platform/renderer/accessible-tree.ts) over the roots the window shows:
// every visible root of the full desktop's one window, or one window of a
// standalone app. It is recomputed once it has stopped changing for 100 ms,
// or once a second while it keeps changing, and sent only when it changed:
// building and sending a window of a few thousand nodes takes 4 to 8 ms, and
// a scroll through a windowed grid changes the tree on every frame. Each node
// carries its frame, so the native side can answer VoiceOver while the
// macOS loop sleeps without calling back into JavaScript.
// `yore.a11y.debug` = "1" traces each publication and action (`[native-a11y]`).
import type { NativeSkiaWindow } from "./skia/objects.ts";
import { accessibleReadingFocus, type AccessibleNode } from "../renderer/accessible-tree.ts";
import type { SkiaAccessibleRoot } from "../renderer/skia-desktop-queries.ts";
import { flagLog } from "../perf-debug.ts";
import { wholeText } from "./whole-text.ts";

const dbg = (...values: unknown[]) => {
  flagLog("yore.a11y.debug", "native-a11y", ...values);
};

/** A node as the native bridge reads it, with its frame in the window's
 *  points as `[x, y, width, height]` when it has one. The bridge asks for a
 *  live frame when it can; the published one answers VoiceOver while
 *  JavaScript may not run (the macOS loop's idle wait, where most queries
 *  arrive), so it is at most one publication old. */
function wire(
  node: AccessibleNode,
  frame: (widget: number) => Frame | null,
  reading: number | null,
): unknown {
  const { frame: _frame, active: _active, focusMark: _mark, live, children, ...rest } = node;
  const rect = frame(node.id);
  return {
    ...rest,
    ...(rect ? { frame: [rect.left, rect.top, rect.width, rect.height] } : {}),
    ...(live ? { live } : {}),
    ...(reading === node.id ? { reading: true } : {}),
    children: children.map((child) => wire(child, frame, reading)),
  };
}

/** Half a character in a name is written as an escape, which only then costs
 *  a second pass: the native side refuses the whole tree for it. */
function written(roots: unknown): string {
  const json = JSON.stringify(roots);
  return /\\ud[89a-f]/.test(json)
    ? JSON.stringify(roots, (_, value: unknown) =>
        typeof value === "string" ? wholeText(value) : value,
      )
    : json;
}

export interface NativeAccessibilityOptions {
  /** How long the tree must have been still before it goes out, and how long
   *  one that keeps changing waits. */
  readonly quietMs?: number;
  readonly longestWaitMs?: number;
  /** Marks the element the keyboard acts on: a reader that follows the
   *  keyboard reads it (VoiceOver has a cursor of its own). */
  readonly marksReading?: boolean;
}

/** For AT-SPI: a tree is built only while a screen reader is on, and what the
 *  keyboard has just reached is to be read now. */
export const AT_SPI_ACCESSIBILITY: NativeAccessibilityOptions = {
  quietMs: 0,
  longestWaitMs: 0,
  marksReading: true,
};

type Frame = { left: number; top: number; width: number; height: number };

/** What one window's accessibility tree is made of, in its own points. */
export interface NativeAccessibleSource {
  /** The roots the window shows, topmost first. */
  roots(): readonly SkiaAccessibleRoot[];
  /** A cheap token that changes whenever `roots()` may (scene and focus
   *  revisions). While it is unchanged the tree is not rebuilt at all, so an
   *  idle window does no accessibility work. */
  revision(): string;
  /** Where a root's widget is drawn in the window, or null when it is gone. */
  frame(root: number, widget: number): Frame | null;
  /** VoiceOver pressed or focused a root's widget. */
  action(root: number, widget: number, action: "press" | "focus"): void;
}

export function createNativeAccessibilityTree(
  source: NativeAccessibleSource,
  window: Pick<
    NativeSkiaWindow,
    "accessibilityTree" | "accessibilityTreeFrames" | "accessibilityWanted"
  >,
  options: NativeAccessibilityOptions = {},
) {
  const { quietMs = 100, longestWaitMs = 1000, marksReading = false } = options;
  // An element's frame is measured when VoiceOver asks for it.
  window.accessibilityTreeFrames((root, widget) => source.frame(root, widget));
  let published = "";
  let reader = 0;
  let publishedRevision: string | null = null;
  /** The newest revision seen and not published, when it was first seen,
   *  and since when some revision has been waiting. */
  let seen: string | null = null;
  let seenAt = 0;
  let waitingSince = 0;
  let disposed = false;
  return {
    /** Recompute and publish the tree when it has changed and has been still
     *  for `quietMs`, or has been changing for `longestWaitMs`. The first
     *  tree, and the one after a VoiceOver action, go out at once. */
    update(now = performance.now()): void {
      if (disposed) return;
      const wanted = window.accessibilityWanted();
      if (wanted !== reader) {
        reader = wanted;
        published = "";
        publishedRevision = null;
      }
      if (!wanted) return;
      const revision = source.revision();
      if (revision === publishedRevision) {
        seen = null;
        return;
      }
      if (publishedRevision !== null) {
        if (seen === null) waitingSince = now;
        if (seen !== revision) {
          seen = revision;
          seenAt = now;
        }
        if (now - seenAt < quietMs && now - waitingSince < longestWaitMs) return;
      }
      seen = null;
      publishedRevision = revision;
      const shown = source.roots();
      const reading = marksReading
        ? accessibleReadingFocus(shown.map((root) => root.nodes))
        : null;
      const roots = shown.map((root) => ({
        root: root.rootId,
        nodes: root.nodes.map((node) =>
          wire(
            node,
            (widget) => {
              const rect = source.frame(root.rootId, widget);
              const told =
                rect &&
                [rect.left, rect.top, rect.width, rect.height].every(Number.isFinite) &&
                rect.width >= 0 &&
                rect.height >= 0;
              return told ? rect : null;
            },
            reading,
          ),
        ),
      }));
      const json = written(roots);
      if (json === published) return;
      published = json;
      dbg("publish", { roots: roots.length, bytes: json.length, ms: performance.now() - now });
      try {
        window.accessibilityTree(json);
      } catch (error) {
        // The last one may show what is not to be read any more.
        published = "";
        window.accessibilityTree("");
        throw error;
      }
    },
    /** A VoiceOver action the bridge queued: 20 press, 21 focus. */
    event(kind: number, root: number, widget: number): void {
      if (disposed) return;
      dbg(kind === 20 ? "press" : "focus", { root, widget });
      source.action(root, widget, kind === 20 ? "press" : "focus");
      publishedRevision = null; // show the result at once
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      window.accessibilityTreeFrames(null);
      window.accessibilityTree("");
    },
  };
}
