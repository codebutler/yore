import type { Dispose, WidgetMountOptions, WidgetNode } from "../gui/widget-kernel.ts";
import type { UiHostServices } from "../gui/internal/host-services.ts";
import type { KeyboardRegistrationPort } from "./keyboard.ts";
import type { DesktopPointerSample, DesktopRightClickSample } from "./input-contract.ts";
import type { ThemePalette } from "./theme-palette.ts";
import type { TypographyState } from "./renderer/types.ts";
import { AsyncRetirement } from "./async-retirement.ts";
import type { TextCaretStyle } from "./renderer/text-caret.ts";
import type { SafeAreaInsets } from "./viewport.ts";

export interface UiScheduler {
  now(): number;
  microtask(callback: () => void): Dispose;
  frame(callback: (time: number) => void): Dispose;
  delay(milliseconds: number, callback: () => void): Dispose;
}

/** A rectangle a floating root may lie in (`UiEnvironmentServices.geometry`). */
export interface FloatingArea {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  /** The most of it one root may take, where the host knows no better than
   *  that a part of the area is free, and not which. */
  readonly most?: { readonly width: number; readonly height: number };
}

export interface UiMount {
  flush(): void;
  unmount(): void;
  dispose(): void;
}

export interface UiEnvironmentServices {
  /** Host can edit and select text in ordinary toolkit input controls. */
  readonly textInput?: boolean;
  readonly geometry: {
    read(this: void): {
      readonly width: number;
      readonly height: number;
      readonly scale: number;
      /** The host's safe area (`viewport.ts`'s `SafeAreaInsets`); absent
       *  for none. A change is heard through `subscribe`. */
      readonly safeArea?: SafeAreaInsets;
    };
    subscribe(this: void, listener: () => void): Dispose;
    /** Where the floating root `root` (a menu, a popover, a tooltip) may
     *  lie, in its own coordinates, when that is not the viewport at (0, 0);
     *  null for a root the host places as every other. A standalone app's
     *  popup root lies in its opener window's coordinates, and its display
     *  is somewhere else in them. */
    floatingArea?(this: void, root: WidgetNode): FloatingArea | null;
    /** The scale of the display root `root` is shown on, when the roots are
     *  not all on one display (a standalone app's windows, each its own OS
     *  window); null for a root the host does not know. `read().scale`
     *  otherwise. A change is heard through `subscribe`. */
    scaleOf?(this: void, root: WidgetNode): number | null;
  };
  readonly preferences: {
    read(): {
      readonly palette: ThemePalette;
      readonly colorScheme: "light" | "dark";
      readonly reducedMotion: boolean;
      readonly textCaretStyle?: TextCaretStyle;
    };
    subscribe(listener: () => void): Dispose;
  };
  readonly scheduler: UiScheduler;
  readonly assets: {
    read(path: string, signal?: AbortSignal): Promise<Uint8Array>;
    /** The asset's bytes at once, for a host whose assets are local files or
     *  in memory (a browser has none). A mask drawn before its icon arrived
     *  is then loaded in that frame, within a budget, instead of drawing
     *  blank. Throws when the asset does not exist. */
    readNow?(path: string): Uint8Array;
    /** Browser SVG decoder for a CanvasKit host without SkSVGDOM. */
    rasterizeSvg?(
      bytes: Uint8Array,
      signal?: AbortSignal,
      size?: "intrinsic",
    ): Promise<{
      width: number;
      height: number;
      data: Uint8ClampedArray;
    }>;
  };
  readonly fonts: {
    ready(families: readonly NonNullable<TypographyState["family"]>[]): Promise<void>;
  };
  readonly keyboard: KeyboardRegistrationPort;
  /** Opens a link selected from styled content. */
  readonly links: { open(href: string): void };
  /** Where the pointer last was, in viewport pixels (null before it has
   *  moved): a menu popped up "at the pointer" opens there. Optional: a host
   *  with no pointer leaves it out. */
  readonly pointer?: {
    read(): { readonly x: number; readonly y: number } | null;
    /** The primary pointing device cannot hover precisely. */
    coarse?(): boolean;
  };
  /** The host presents a canvas drawn in a worker by itself, with no frame
   *  callback after a commit (the DOM without its compositor): an animated
   *  canvas runs on its own frame clock. Absent or false: the renderer shows
   *  the frames and asks for each next one. The renderer's own transfer
   *  tokens say the same (`displayPaced`); this is for an app worker, which
   *  must know before main has answered. */
  selfPacedCanvases?(this: void): boolean;
  /** How this host's text editor lays out a line far longer than the window.
   *  Absent: whole. */
  readonly longLines?: LongLineLayout;
  /** Synchronous host pointer observation for GUI gestures that must stop a
   *  default action before the next renderer event. */
  readonly pointerAction?: {
    subscribe(
      listener: (sample: DesktopPointerSample) => "prevent-default" | "consume" | undefined,
      family?: "pointer" | "mouse",
    ): Dispose;
    contextMenu(listener: (sample: DesktopRightClickSample) => "consume" | undefined): Dispose;
  };
}

/** `whole`: all of the line, at a cost in memory that grows with its length.
 *  `in-part`: only what shows of it. */
export type LongLineLayout = "whole" | "in-part";

const NO_HOST_SERVICES: UiHostServices = Object.freeze({});

/** Host-owned services and root mounting. Native targets stay in the mount closure. */
export class UiEnvironment {
  readonly retirement = new AsyncRetirement();
  readonly #mounts = new Map<UiMount, WidgetNode>();
  #disposed = false;
  #hostServices: UiHostServices | null = null;
  readonly #cleanups: Dispose[] = [];

  constructor(
    readonly services: UiEnvironmentServices,
    private readonly mountRoot: (
      root: WidgetNode,
      environment: UiEnvironment,
      options: WidgetMountOptions,
    ) => UiMount,
    private readonly releaseServices: Dispose = () => {},
  ) {}

  get disposed(): boolean {
    return this.#disposed;
  }
  get mountedRoots(): number {
    return this.#mounts.size;
  }
  /** Every root mounted now, in the order they were mounted. */
  roots(): readonly WidgetNode[] {
    return [...this.#mounts.values()];
  }

  /** The windows, files, sessions and state store the host attached
   *  (sdk/gui/internal/host-services.ts); empty until it has. */
  get hostServices(): UiHostServices {
    return this.#hostServices ?? NO_HOST_SERVICES;
  }

  /** Whether the host has attached its services yet. */
  get hasHostServices(): boolean {
    return this.#hostServices !== null;
  }

  /** Attach the host's services, once, before anything is mounted (a widget
   *  mounted earlier would have resolved none). The set is copied, so the
   *  caller cannot change it afterwards. */
  attachHostServices(services: UiHostServices): void {
    if (this.#disposed) throw new Error("UI environment is disposed");
    if (this.#hostServices) throw new Error("UI environment already has host services");
    if (this.#mounts.size)
      throw new Error("UI environment host services must be attached before it mounts a root");
    this.#hostServices = Object.freeze({ ...services });
  }

  mount(root: WidgetNode, options: WidgetMountOptions = {}): UiMount {
    if (this.#disposed) throw new Error("UI environment is disposed");
    if (!root._mountableAsRoot()) throw new Error("UI environment can only mount a detached root");
    const nativeMount = this.mountRoot(root, this, options);
    return this.ownMount(root, nativeMount);
  }

  /** Host integration for a semantic root mounted into a specialized destination.
   * The native target stays in that host; ownership and teardown stay here. */
  ownMount(root: WidgetNode, nativeMount: UiMount): UiMount {
    if (this.#disposed) {
      nativeMount.dispose();
      throw new Error("UI environment is disposed");
    }
    if ((root._root?.environment ?? null) !== this) {
      nativeMount.dispose();
      throw new Error("Host mount did not attach the owning UI environment");
    }
    let closed = false;
    let disposing = false;
    const unmount = () => {
      if (closed) return;
      closed = true;
      this.#mounts.delete(mount);
      nativeMount.unmount();
    };
    const mount: UiMount = {
      flush: () => {
        if (!closed) nativeMount.flush();
      },
      unmount,
      dispose: () => {
        if (closed || disposing) return;
        disposing = true;
        try {
          // Disposing the root runs its cleanups newest first, and the one
          // below unmounts the tree among them, as when the root is
          // disposed by itself: a cleanup the host owned before the mount
          // (closing a native window) runs after the tree let go of what it
          // drew there, never before.
          nativeMount.dispose();
        } finally {
          closed = true;
          this.#mounts.delete(mount);
        }
      },
    };
    this.#mounts.set(mount, root);
    root.own(() => {
      mount.unmount();
    });
    return mount;
  }

  /** Register an environment-lifetime service subscription. */
  own(dispose: Dispose): void {
    if (this.#disposed) throw new Error("UI environment is disposed");
    this.#cleanups.push(dispose);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const errors: unknown[] = [];
    for (const mount of this.#mounts.keys()) {
      try {
        mount.dispose();
      } catch (error) {
        errors.push(error);
      }
    }
    this.#mounts.clear();
    for (const cleanup of this.#cleanups.splice(0).reverse()) {
      try {
        cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      this.releaseServices();
    } catch (error) {
      errors.push(error);
    }
    if (errors.length) throw new AggregateError(errors, "UI environment teardown failed");
  }
}
