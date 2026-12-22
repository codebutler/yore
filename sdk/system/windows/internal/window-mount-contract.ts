import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import type { Window } from "../../../gui/toolkit.ts";
import type { DocumentCfg } from "../../documents/model.ts";
import type { WindowDocument } from "../../../gui/internal/document.ts";

type BodyPart = WidgetNode | null | undefined;
type BodyNode = BodyPart | BodyPart[];

/** Typed semantic construction spec shared by application contexts and
 * concrete desktop mount adapters. Native peers and renderer targets never
 * cross this boundary. */
export interface WindowManifest {
  app: string;
  title: string;
  label?: string;
  labelSuffix?: string;
  minId?: string;
  minimized?: boolean;
  noResize?: boolean;
  resizeY?: boolean;
  noClose?: boolean;
  noMinimize?: boolean;
  noMaximize?: boolean;
  noCollapse?: boolean;
  noTitlebar?: boolean;
  dragAnywhere?: boolean;
  noActivate?: boolean;
  noTaskButton?: boolean;
  utility?: boolean;
  /** A tool window its maker will own (a dock panel's float): a host with
   *  real OS windows keeps it above its owner as a utility window. */
  toolWindow?: boolean;
  /** What is behind it shows where it draws nothing. Only for a window that
   *  is an OS window of its own; elsewhere its background decides. */
  seeThrough?: boolean;
  compact?: boolean;
  paper?: boolean;
  sticky?: boolean;
  alwaysOnTop?: boolean;
  modal?: boolean;
  sheet?: Window | null;
  dialog?: "alert" | "resizable" | "floating";
  trayId?: string;
  aspectBody?: string;
  exactInitialSize?: boolean;
  minWidth?: number | "content";
  minHeight?: number | "content";
  contentWidth?: number | null;
  contentHeight?: number | null;
  width?: number | null;
  height?: number | null;
  center?: boolean;
  /** Where the frame's top-left goes when it first shows, before it reveals
   *  (a window built in code that was moved before it was shown). Beats a
   *  remembered place, centring and the cascade. */
  position?: { readonly left: number; readonly top: number } | null;
  /** Space reserved at the right edge for a window's first placement. */
  defaultRightInset?: number;
  startClosed?: boolean;
  userClosed?: boolean;
  group?: string;
  groupLead?: boolean;
  /** Keep subordinate members visible when the application stacks its group on phones. */
  mobileGroupStack?: boolean;
  independentClose?: boolean;
  mobileClusterSeparator?: "subtle" | "strong";
  dockTo?: string;
  dockSide?: "left" | "right" | "top" | "bottom";
  dockAlign?: "start" | "center" | "end";
  dockFitHeight?: boolean | string;
  dockFitWidth?: boolean;
  onClose?: (win: Window) => void | Promise<void>;
  /** Compatibility declaration: every toolkit root is already isolated. */
  isolated?: boolean;
  /** The document chrome: an editor's `DocumentCfg` (installed when the
   *  window mounts), or a document kind's `WindowDocument` the window is made
   *  to show (`WindowOptions.document`; the kind installs its chrome). */
  document?: DocumentCfg | WindowDocument | null;
  singleton?: boolean;
  instanceKey?: string | number | null;
  rememberGeom?: boolean;
  body?: BodyNode | Promise<BodyNode> | (() => BodyNode | Promise<BodyNode>);
  /** Runs when the window is on the desktop and before it is shown; `setup`
   *  runs once it has been. */
  prepare?: (appWindow: Window) => void;
  setup?: (appWindow: Window) => unknown;
}

export interface WindowGeometryStore {
  load(key: string): { left: number; top: number; width: number; height: number } | null;
  save(key: string, geometry: { left: number; top: number; width: number; height: number }): void;
}
