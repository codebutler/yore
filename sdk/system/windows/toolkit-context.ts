// The finite window services a toolkit app factory needs. The desktop's full
// AppFactoryContext satisfies this contract; standalone hosts implement the
// same lifecycle without inventing VFS, catalog or URL services.
import type { Window } from "../../gui/window.ts";
import type { Dispose } from "../../gui/widget-kernel.ts";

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

/** Semantic construction values accepted by the ordinary toolkit lifecycle. */
export interface ToolkitWindowManifest extends Omit<ToolkitWindowOpts, "hideOnClose"> {
  onClose?: (appWindow: Window) => void | Promise<void>;
  setup?: (appWindow: Window) => unknown;
}

/** Window acquisitions and notifications scoped to one exact app process. */
export interface ToolkitAppWindowContext {
  mount(manifest: ToolkitWindowManifest): Promise<Window>;
  windows(): readonly Window[];
  frontmost(): Window | null;
  show(appWindow: Window): void;
  hide(appWindow: Window): void;
  close(appWindow: Window): Promise<boolean>;
  onBeforeClose(appWindow: Window, callback: () => void): Dispose;
}

export interface ToolkitAppContext {
  readonly appId: string;
  readonly windows: ToolkitAppWindowContext;
}
