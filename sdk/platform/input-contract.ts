/** One pointer press, release or move anywhere on the desktop. */
export interface DesktopPointerSample {
  readonly phase: "down" | "move" | "up" | "cancel" | "click" | "leave";
  /** The button that went down or up (0 left, 1 middle, 2 right); -1 for a move. */
  readonly button: number;
  /** The buttons held, as bits (1 left, 2 right, 4 middle). */
  readonly buttons: number;
  readonly pointerId?: number;
  readonly pointerType?: "mouse" | "touch" | "pen" | "unknown";
  readonly detail?: number;
  readonly x: number;
  readonly y: number;
  /** Over a window, the taskbar, an icon or a control, not the bare desktop. */
  readonly overChrome: boolean;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

/** A right click on the bare desktop, before its default menu opens. */
export interface DesktopRightClickSample {
  readonly x: number;
  readonly y: number;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}
