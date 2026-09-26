import {
  Box,
  Button,
  Span,
  Surface,
  accentColor,
  foregroundColor,
  windowColor,
  type Window,
} from "../sdk/gui/toolkit.ts";
import type { UiEnvironment } from "../sdk/platform/ui-environment.ts";
import type { AppRuntime } from "../sdk/system/apps/internal/app-runtime.ts";
import type { DesktopWindowSystem } from "../sdk/system/windows/internal/desktop-window-system.ts";
import { createTaskbarSurface, StartMenuSurface } from "./taskbar/surface.ts";

/** A desktop's shell roots share the app environment and window policy. */
export function createDesktopSession(options: {
  environment: UiEnvironment;
  runtime: AppRuntime;
  windows: DesktopWindowSystem;
}) {
  const { environment, runtime, windows } = options;
  let disposed = false;
  let launchRevision = 0;
  let menu: Surface | null = null;
  let errorSurface: Surface | null = null;
  const roots: Surface[] = [];
  const tasks = new Box().flexRow().gap(4).grow().minW(0).scrollX();
  const status = new Span().controlId("desktop-status").text("Yore").size(13).maxW(300).ellipsis();
  const buttons = new Map<Window, Button>();
  const frameListeners = new Map<Window, () => void>();
  const desktop = new Surface({ shadow: false })
    .controlId("yore-desktop")
    .absolute()
    .z(10)
    .bg(accentColor(0.12));
  const bar = createTaskbarSurface().absolute().h(32).gap(6).padX(6);
  const start = new Button("Start").controlId("yore-start-button").w(76);
  bar.child(start).child(tasks).child(status);

  function closeMenu() {
    const previous = menu;
    menu = null;
    previous?.dispose();
  }
  function closeError() {
    const previous = errorSurface;
    errorSurface = null;
    previous?.dispose();
  }
  function showError(id: string, error: unknown) {
    if (disposed) return;
    closeError();
    const message = error instanceof Error ? error.message : String(error);
    status.text("Launch failed");
    const { width, height } = environment.services.geometry.read();
    const notice = new Surface({ shadow: false })
      .controlId("desktop-error")
      .absolute()
      .left(8)
      .top(Math.max(0, height - 130))
      .w(Math.max(1, width - 16))
      .h(88)
      .z(1001)
      .bg(windowColor())
      .border(foregroundColor(0.5), 1)
      .uiFont()
      .size(15)
      .flexCol()
      .padX(8)
      .padY(6)
      .gap(4);
    notice.child(new Span().text(`Could not open ${runtime.APPS[id]?.label ?? id}`).nowrap());
    notice.child(new Span().controlId("desktop-error-message").text(message).nowrap().ellipsis());
    notice.child(
      new Button("Dismiss").controlId("desktop-error-dismiss").w(100).onClick(closeError),
    );
    errorSurface = notice;
    try {
      notice.open(environment);
    } catch (failure) {
      errorSurface = null;
      notice.dispose();
      throw failure;
    }
  }
  async function openApp(id: string) {
    const revision = ++launchRevision;
    closeMenu();
    closeError();
    status.text(`Opening ${runtime.APPS[id]?.label ?? id}…`);
    try {
      await runtime.openApp(id);
      if (!disposed && revision === launchRevision) {
        status.text("Yore");
        refresh();
      }
    } catch (error) {
      if (revision === launchRevision) showError(id, error);
    }
  }
  function toggleMenu() {
    if (disposed) return;
    if (menu) {
      closeMenu();
      return;
    }
    const { width, height } = environment.services.geometry.read();
    const overlay = new StartMenuSurface()
      .controlId("yore-start-menu")
      .absolute()
      .left(0)
      .top(0)
      .w(width)
      .h(Math.max(0, height - 32))
      .z(999);
    const panel = new Box()
      .absolute()
      .left(4)
      .top(4)
      .w(Math.min(320, width - 8))
      .h(Math.max(1, height - 40))
      .flexCol()
      .gap(2)
      .padX(6)
      .padY(6)
      .bg(windowColor())
      .border(foregroundColor(0.5), 1)
      .scrollY();
    panel.child(new Span().text("Applications").size(18).flexNone());
    for (const [id, app] of Object.entries(runtime.APPS).sort((a, b) =>
      a[1].label.localeCompare(b[1].label),
    )) {
      panel.child(
        new Button(app.label)
          .nowrap()
          .controlId(`desktop-app-${id}`)
          .h(28)
          .flexNone()
          .onClick(() => {
            void openApp(id);
          }),
      );
    }
    // Backdrop is a separate child so a menu click cannot dismiss a newly opened menu.
    overlay
      .child(
        new Box()
          .absolute()
          .left(0)
          .top(0)
          .w(width)
          .h(Math.max(0, height - 32))
          .onClick(closeMenu),
      )
      .child(panel);
    menu = overlay;
    try {
      overlay.open(environment);
    } catch (error) {
      menu = null;
      overlay.dispose();
      throw error;
    }
  }
  start.onClick(toggleMenu);
  function refresh() {
    if (disposed) return;
    const live = new Set(windows.windows());
    for (const [win, button] of buttons) {
      if (!live.has(win)) {
        frameListeners.get(win)?.();
        frameListeners.delete(win);
        buttons.delete(win);
        button.dispose();
      }
    }
    for (const win of live) {
      let button = buttons.get(win);
      if (!button) {
        button = new Button()
          .ellipsis()
          .controlId(`desktop-task-${win.frameId()}`)
          .w(150)
          .flexNone();
        buttons.set(win, button);
        button.onClick(() => {
          closeMenu();
          const state = win.frameState();
          if (state.closed || state.minimized) windows.show(win);
          else if (state.active) windows.minimize(win);
          else windows.bringToFront(win);
          refresh();
        });
        tasks.child(button);
        frameListeners.set(
          win,
          win.onFrameEvent((event) => {
            if (disposed) return;
            if (event.type === "intent") {
              if (event.intent.type === "minimize") windows.minimize(win);
              else if (event.intent.type === "close")
                void windows.close(win).catch((error) => showError(win.app() ?? "", error));
            }
            refresh();
          }),
        );
      }
      button.text(win.taskLabel() || win.label() || win.name() || "Window");
      button.bg(win.frameState().active ? accentColor(0.25) : windowColor());
    }
  }
  function layout() {
    const { width, height } = environment.services.geometry.read();
    desktop.left(0).top(0).w(width).h(height);
    bar
      .left(0)
      .top(Math.max(0, height - 32))
      .w(width);
    closeMenu();
    closeError();
  }
  let unsubscribe = () => {};
  function dispose() {
    if (disposed) return;
    disposed = true;
    const failures: unknown[] = [];
    for (const cleanup of [
      ...frameListeners.values(),
      unsubscribe,
      closeMenu,
      closeError,
      ...roots.reverse().map((root) => () => root.dispose()),
    ]) {
      try {
        cleanup();
      } catch (error) {
        failures.push(error);
      }
    }
    buttons.clear();
    frameListeners.clear();
    if (failures.length) throw new AggregateError(failures, "Desktop shell disposal failed");
  }
  try {
    layout();
    for (const root of [desktop, bar]) {
      roots.push(root);
      root.open(environment);
    }
    unsubscribe = environment.services.geometry.subscribe(layout);
    refresh();
  } catch (error) {
    try {
      dispose();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], "Desktop shell setup failed");
    }
    throw error;
  }
  return { refresh, dispose };
}
