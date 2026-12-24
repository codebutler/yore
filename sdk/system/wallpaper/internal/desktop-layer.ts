// The full-desktop layer (G5): one widget mounted over the whole desktop as a
// wallpaper (behind the windows) or a screensaver (over everything).
// It is the one mount every desktop visual uses — a TypeScript wallpaper, a
// Wren program, a made Wrench app — and the public face of it is
// `Wallpaper.mountDesktopLayer` (sdk/system/wallpaper.ts). What it holds draws
// like any widget (a Canvas paints through G4's drawing thread), and the kind
// decides only where it sits, whether it takes the pointer, and what ends it.
//
// | kind      | sits                   | pointer       | keys                    | ends on                      |
// |-----------|------------------------|---------------|-------------------------|------------------------------|
// | wallpaper | behind the windows     | none, or auto | while the desktop has   | its dispose, or its caller's |
// |           |                        |               | the keyboard (below)    | lifetime                     |
// | saver     | over everything, black | none          | none (input dismisses)  | the screen saver ending      |
//
// A wallpaper's command shortcuts work while the desktop has the keyboard.
// With keys enabled its content also hears keys while a window is active,
// except keys typed in text fields. Screensavers never take keys.
//
// `localStorage["yore.desktopLayer.debug"]="1"` traces mounts and keys
// (`[desktop-layer]`).

import { Box, Color, Window } from "../../../gui/toolkit.ts";
import type { Command } from "../../../gui/commands.ts";
import type { ChordSample } from "../../../gui/shortcuts.ts";
import type { Widget } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import { beginKeyHold, withKeyHold } from "../../../gui/internal/key-hold.ts";
import { matchesLiveCommandKey } from "../../../gui/internal/key-hold-policy.ts";
import { setWindowDrawing, windowDrawing } from "../../../gui/internal/window-drawing.ts";
import { windowLifetime } from "../../../gui/internal/window-lifetime.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { systemLayer } from "../../../gui/internal/system-layer.ts";
import { Z_LAYERS } from "../../../platform/z-bands.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import { onAwarenessActivity } from "../../../platform/input.ts";
import type { KeyInput } from "../../../platform/keyboard.ts";
import type { DrawingThread } from "../../../platform/drawing/thread.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import type { WidgetEventResponse } from "../../../platform/renderer/types.ts";
import { screensaverActive } from "../../screensaver/internal/active.ts";
import { desktopEnvironment } from "../../environment/internal/ui-environment.ts";
import { activeSemanticWindow } from "../../windows/internal/index.ts";

/** What a desktop layer is: a wallpaper behind the windows, or a screensaver over everything. */
export type DesktopLayerKind = "wallpaper" | "saver";

/** How a desktop layer is put up. */
export interface DesktopLayerOptions {
  /** A wallpaper (behind the windows) or a screensaver (over everything). */
  readonly kind: DesktopLayerKind;
  /** "auto" lets a wallpaper take pointer input over the bare desktop
   *  ("none", the default, leaves every press to what is beneath it). */
  readonly pointer?: "auto" | "none";
  /** Deliver keys outside text fields to the content, even while a window
   *  is active. Window command shortcuts only run on the bare desktop,
   *  whether this is enabled or not. Screensavers never take keys. */
  readonly keys?: boolean;
  /** The backdrop behind the content (transparent by default). */
  readonly background?: Color;
  /** Ends the layer (the calling program's lifetime, supplied for it). */
  readonly signal?: AbortSignal;
  /** Where its canvases draw (the calling program's thread, supplied for it). */
  readonly drawing?: DrawingThread | null;
  /** The desktop it goes on (the calling program's, supplied for it). */
  readonly environment?: UiEnvironment;
}

const dbg = (...values: unknown[]) => {
  flagLog("yore.desktopLayer.debug", "desktop-layer", ...values);
};

/** The z-index of each kind. A wallpaper is the desktop's background, above
 *  the blueprint grid (shell/desktop/blueprint.ts) only by mounting after it.
 *  A saver sits above the runner's fading #saver-backdrop (`saver`) and the
 *  hosted screen the runner lifts to `saver + 1`, on a black of its own. */
const Z_OF: Readonly<Record<DesktopLayerKind, number>> = {
  wallpaper: Z_LAYERS.background,
  saver: Z_LAYERS.saver + 2,
};

/** How a wallpaper routes a key: content and commands on the bare desktop,
 *  opted-in content only while a window is active. */
export function desktopKeyRoute(keys: boolean, windowActive: boolean): "all" | "form" | "none" {
  return !windowActive ? "all" : keys ? "form" : "none";
}

/** A wallpaper leaves desktop icon keys alone unless its content opted in
 *  or a live command claims this exact chord. */
export function desktopVisualTakesKey(
  keys: boolean,
  windowActive: boolean,
  commands: readonly Command[],
  sample: ChordSample,
): boolean {
  return (
    desktopKeyRoute(keys, windowActive) !== "none" &&
    (keys || matchesLiveCommandKey(commands, sample))
  );
}

let makeLayer: (content: Widget, options: DesktopLayerOptions) => DesktopLayer;

/**
 * A program's content shown full-desktop: a wallpaper behind the windows, or a screensaver over everything.
 *
 * `Wallpaper.mountDesktopLayer` puts one up. With `keys` enabled a wallpaper hears keys in its
 * content outside text fields, even while a window is active; window command
 * shortcuts run only while the bare desktop has the keyboard; a key its content does not use goes on to the desktop. A
 * screensaver hears none: any input ends the screen saver. The layer goes
 * when it is disposed, when the program ends, or — given a window — when the
 * window closes. Disposing the layer also disposes the supplied window.
 * Content is owned by one layer; a window cannot be mounted
 * again after its layer is disposed. Make a fresh window to reopen it.
 *
 * @example
 * ```wren
 * import "gui/pictures" for Canvas
 * import "system/wallpaper" for Wallpaper
 * var canvas = Canvas.new().widthSizing("fill").heightSizing("fill")
 * var layer = Wallpaper.mountDesktopLayer(canvas, {"kind": "wallpaper"})
 * System.print(layer.kind) //> wallpaper
 * layer.dispose()
 * System.print(layer.isVisible()) //> false
 * ```
 */
export class DesktopLayer {
  readonly #kind: DesktopLayerKind;
  readonly #root: Box;
  readonly #cleanups: (() => void)[] = [];
  #disposed = false;

  static {
    makeLayer = (content, options) => new DesktopLayer(content, options);
  }

  private constructor(content: Widget, options: DesktopLayerOptions) {
    const { kind } = options;
    const win = content instanceof Window ? content : null;
    const signal = (win ? windowLifetime(win) : undefined) ?? options.signal;
    if (signal?.aborted) throw new Error("The program that showed the layer has ended.");
    if (win && (win.lifecycle !== "detached" || win.isClosed()))
      throw new Error("The window is already shown, closed, or belongs to a desktop layer.");
    if (!win && (content.lifecycle !== "detached" || content.parent !== null))
      throw new Error("A desktop layer needs detached content with no parent.");
    this.#kind = kind;
    const environment = options.environment ?? desktopEnvironment();
    const root = systemLayer(new Box(), Z_OF[kind])
      .fixed()
      .inset(0)
      .w("100vw")
      .h("100vh")
      .pointerEvents(kind === "saver" ? "none" : (options.pointer ?? "none"));
    this.#root = root;
    // A saver is black wherever it draws nothing, from its first frame (the
    // runner's backdrop fades in). Black by design, not a theme colour.
    if (kind === "saver") root.background(Color.hex("#000000"));
    let releasePresentation: (() => void) | undefined;
    let body: Box | undefined;
    try {
      releasePresentation = win ? windowSystem(win).claimPresentation() : undefined;
      if (win) {
        // The window's content fills this presentation instead of its frame.
        body = new Box()
          .widthSizing("fill")
          .heightSizing("fill")
          .flexCol()
          .background(options.background ?? Color.transparent)
          .foreground(Color.foreground);
        for (const node of win.childNodes.slice()) body.child(node);
        root.child(body);
      } else root.child(content);
      // Its canvases draw in the window's thread, else the caller's.
      setWindowDrawing(root, (win ? windowDrawing(win) : null) ?? options.drawing);
      const mount = environment.mount(root);
      this.#cleanups.push(() => {
        mount.dispose();
      });
      // A saver no runner plays (a program put it up) has nothing else to end
      // it, and lies over everything: a press or a key does.
      if (kind === "saver")
        this.#cleanups.push(
          onAwarenessActivity(() => {
            if (!screensaverActive.get()) this.dispose();
          }),
        );
      else
        this.#cleanups.push(
          environment.services.keyboard.push("desktop-layer", (key) => {
            if (!this.isVisible() || key.inText) return false;
            const windowActive = activeSemanticWindow() !== null;
            if (
              !desktopVisualTakesKey(
                options.keys ?? false,
                windowActive,
                win?.commands() ?? [],
                key,
              )
            )
              return false;
            const used = win
              ? deliverToWindow(win, key, !windowActive, () => this.isVisible())
              : deliverToContent(content, key, () => this.isVisible());
            dbg("key", key.kind, key.key, used ? "used" : "passed");
            return used;
          }),
        );
      if (signal) {
        if (signal.aborted)
          queueMicrotask(() => {
            this.dispose();
          });
        else {
          const end = () => {
            this.dispose();
          };
          signal.addEventListener("abort", end, { once: true });
          this.#cleanups.push(() => {
            signal.removeEventListener("abort", end);
          });
        }
      }
    } catch (error) {
      // Admission failed: restore content before retiring the partial mount.
      if (win && body) {
        for (const node of body.childNodes.slice()) win.child(node);
      } else if (!win && content.parent === root) root.remove(content);
      this.dispose();
      root.dispose();
      releasePresentation?.();
      throw error;
    }
    if (win) {
      // Forced layer teardown is the window disappearing too. Form already
      // runs its Unload exactly once when disposed by an owner; normal close()
      // awaits Unload before reaching our onLeave listener.
      this.#cleanups.push(() => {
        win.dispose();
      });
      windowSystem(win).onLeave(() => {
        this.dispose();
      });
      win.own(() => {
        this.dispose();
      });
    }
    root.own(() => {
      this.dispose();
    });
    dbg("mount", kind, win ? "window" : "widget");
  }

  /** "wallpaper" or "saver". */
  get kind(): DesktopLayerKind {
    return this.#kind;
  }

  /** Whether it is on the desktop and not hidden. */
  isVisible(): boolean {
    return !this.#disposed && this.#root.lifecycle === "mounted" && !this.#root.isHidden();
  }

  /** Shows it again after `hide()`. */
  show(): void {
    if (!this.#disposed) this.#root.hidden(false);
  }

  /** Hides it, keeping what it holds (`show()` brings it back). */
  hide(): void {
    if (!this.#disposed) this.#root.hidden(true);
  }

  /** Takes the layer off the desktop and disposes what it holds, including
   *  a supplied Window. A Form follows its ordinary forced-disposal Unload;
   *  use the Form's close() to wait for Unload before removing its content. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    // The mount last: disposing it disposes the root and what it holds.
    for (const fn of this.#cleanups.splice(0).reverse()) fn();
    dbg("dispose", this.#kind);
  }
}

/** The key as a key stroke on a widget. */
function stroke(key: KeyInput) {
  return {
    kind: key.kind,
    key: key.key,
    code: key.code,
    keyCode: key.keyCode,
    location: key.location,
    repeat: key.repeat,
    composing: key.composing,
    inText: key.inText,
    inLocalControl: key.inLocalControl ?? false,
    shift: key.shift,
    ctrl: key.ctrl,
    alt: key.alt,
    meta: key.meta,
  };
}

const taken = (response: WidgetEventResponse | undefined) =>
  response?.type === "consume" || response?.type === "prevent-default";

/** A key event at the content's root: its own key handlers hear it. */
function deliverToContent(content: Widget, key: KeyInput, visible: () => boolean): boolean {
  if (content.lifecycle !== "mounted") return false;
  const sample = stroke(key);
  // A Wren handler answers later: the key is held, as a window's is.
  const hold = beginKeyHold({
    scope: content,
    sample: key,
    replay: () => "none",
    alive: () => visible() && content.lifecycle === "mounted",
  });
  const response = withKeyHold(hold, () =>
    widgetKernel(content).dispatchEvent({
      type: "key",
      id: content.id,
      kind: sample.kind,
      key: sample.key,
      code: sample.code,
      keyCode: sample.keyCode,
      location: sample.location,
      repeat: sample.repeat,
      composing: sample.composing,
      inText: sample.inText,
      inLocalControl: sample.inLocalControl,
      modifiers: { shift: sample.shift, ctrl: sample.ctrl, alt: sample.alt, meta: sample.meta },
    }),
  );
  const { held, prevented } = hold.commit();
  return held || prevented || taken(response);
}

/** A window shown as the layer hears the key through its own route: its key
 *  handlers, then its commands' keys (a Wren handler that answers later
 *  holds the key, and the commands run once it has not prevented it). */
function deliverToWindow(
  win: Window,
  key: KeyInput,
  commandsAllowed: boolean,
  visible: () => boolean,
): boolean {
  if (win.lifecycle === "disposed") return false;
  const sample = stroke(key);
  const commands = () =>
    commandsAllowed && key.kind === "down" && windowSystem(win).runCommandKeys(sample);
  const hold = beginKeyHold({
    scope: win,
    sample: key,
    commandChord: commandsAllowed && matchesLiveCommandKey(win.commands(), key),
    replay: () => (commands() ? "command" : "none"),
    alive: () => visible() && win.lifecycle !== "disposed",
  });
  const response = withKeyHold(hold, () => windowSystem(win).deliverKey(sample));
  const { held, prevented } = hold.commit();
  if (held || prevented || taken(response)) return true;
  // Nothing in it answered: a command's key still runs.
  return commands();
}

/** Mounts `content` over the whole desktop as a `kind` layer. The content
 *  fills it (give a Canvas `fill()`). */
export function mountDesktopLayer(content: Widget, options: DesktopLayerOptions): DesktopLayer {
  return makeLayer(content, options);
}
