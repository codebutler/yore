import type { Window } from "../../../gui/toolkit.ts";
import type { Dispose } from "../../../gui/widget-kernel.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import type { AppFactoryContext } from "../../apps/internal/app-registry-types.ts";

export interface ToolkitWindowOpts {
  app: string;
  title: string;
  label?: string;
  singleton?: boolean;
  minimized?: boolean;
  noResize?: boolean;
  noMaximize?: boolean;
  noMinimize?: boolean;
  utility?: boolean;
  alwaysOnTop?: boolean;
  noTaskButton?: boolean;
  trayId?: string;
  center?: boolean;
  aspectBody?: string;
  exactInitialSize?: boolean;
  contentWidth?: number;
  contentHeight?: number;
  width?: number;
  height?: number;
  minWidth?: number | "content";
  minHeight?: number | "content";
  hideOnClose?: boolean;
}

export interface ToolkitAppHooks<T> {
  onShow?: (value: T) => void | Promise<void>;
  onHide?: (value: T) => void;
  onClose?: (value: T) => void;
  onQuit?: (value: T) => void | Promise<void>;
}

export interface ToolkitAppDevelopment {
  readonly instance: object;
  owns(appWindow: Window): boolean;
  release(appWindow: Window): void | Promise<void>;
  adopt(appWindow: Window): Promise<void>;
}

// These maps deliberately span hot-reloaded factory instances. A cached
// semantic Window keeps one close route, which always resolves the callbacks
// owned by the current content generation rather than an obsolete factory.
const windowCloseHooks = new WeakMap<Window, () => void>();
const windowHideHooks = new WeakMap<Window, () => void>();
const windowCloseSubscriptions = new WeakMap<Window, Dispose>();

/** One-window toolkit lifecycle bound to the exact factory process context. */
export function toolkitApp<T>(
  context: AppFactoryContext,
  opts: ToolkitWindowOpts,
  build: (appWindow: Window) => T,
  hooks: ToolkitAppHooks<T> = {},
) {
  if (context.appId !== opts.app)
    throw new Error(`Toolkit app ${opts.app} cannot use ${context.appId}'s factory context`);

  const { hideOnClose, ...manifest } = opts;
  const instances = new Map<Window, T>();
  const generations = new WeakMap<Window, Dispose>();

  function adopt(appWindow: Window) {
    generations.set(appWindow, widgetKernel(appWindow).beginContentGeneration());
    const value = build(appWindow);
    instances.set(appWindow, value);
    windowCloseHooks.set(appWindow, () => {
      const current = instances.get(appWindow);
      if (current !== undefined) hooks.onClose?.(current);
    });
    if (hooks.onClose && !windowCloseSubscriptions.has(appWindow)) {
      const release = context.windows.onBeforeClose(appWindow, () =>
        windowCloseHooks.get(appWindow)?.(),
      );
      windowCloseSubscriptions.set(appWindow, release);
    }
    if (hideOnClose) windowHideHooks.set(appWindow, hide);
  }

  /** Show a window (a new one unless the app is a singleton) and resolve to
   *  its built value. `prepare` runs on that value after it is built and
   *  before the window shows (a multi-window app places it there), so two
   *  concurrent shows never mix up their windows. */
  async function show(prepare?: (value: T) => void): Promise<T | undefined> {
    const win = await context.windows.mount({
      ...manifest,
      onClose: hideOnClose ? (closing) => windowHideHooks.get(closing)?.() : undefined,
      setup: adopt,
    });
    const value = instances.get(win);
    if (value !== undefined) prepare?.(value);
    context.windows.show(win);
    if (value !== undefined) await hooks.onShow?.(value);
    return value;
  }

  function hide() {
    for (const appWindow of context.windows.windows()) {
      const value = instances.get(appWindow);
      if (value !== undefined) hooks.onHide?.(value);
      context.windows.hide(appWindow);
    }
  }

  function isVisible() {
    return context.windows
      .windows()
      .some((appWindow) => !windowSystem(appWindow).frameState().minimized);
  }

  function active(): T | undefined {
    const appWindow = context.windows.frontmost();
    return appWindow ? instances.get(appWindow) : undefined;
  }

  function onQuit() {
    const values = [...instances.values()];
    instances.clear();
    const errors: unknown[] = [];
    const pending: Promise<void>[] = [];
    for (const value of values) {
      try {
        const result = hooks.onQuit?.(value);
        if (result)
          pending.push(
            Promise.resolve(result).catch((error) => {
              errors.push(error);
            }),
          );
      } catch (error) {
        errors.push(error);
      }
    }
    const report = () => {
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, "Toolkit application cleanup failed");
    };
    if (pending.length) return Promise.all(pending).then(report);
    report();
    return undefined;
  }

  const development: ToolkitAppDevelopment = {
    get instance() {
      return instance;
    },
    owns: (appWindow) => instances.has(appWindow),
    release(appWindow) {
      const value = instances.get(appWindow);
      const cleanup = () => {
        instances.delete(appWindow);
        windowCloseHooks.delete(appWindow);
        windowHideHooks.delete(appWindow);
        windowCloseSubscriptions.get(appWindow)?.();
        windowCloseSubscriptions.delete(appWindow);
        generations.get(appWindow)?.();
        generations.delete(appWindow);
      };
      try {
        const result = value === undefined ? undefined : hooks.onQuit?.(value);
        if (result) return Promise.resolve(result).finally(cleanup);
      } catch (error) {
        cleanup();
        throw error;
      }
      cleanup();
      return undefined;
    },
    async adopt(appWindow) {
      adopt(appWindow);
      const value = instances.get(appWindow);
      if (value !== undefined) await hooks.onShow?.(value);
    },
  };
  const instance = { show, hide, isVisible, active, onQuit, development };
  return instance;
}
