// Renderer-neutral pointer stream contract.
//
// A Widget can expose a continuous pointer stream without importing the DOM
// event adapter. The renderer owns pointer capture and hit testing; callers
// receive only this value-shaped sample and can request semantic handling.

export interface PointerSample {
  readonly pointerId: number;
  readonly button: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly movementX: number;
  readonly movementY: number;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly detail: number;
  readonly pointerType: "mouse" | "touch" | "pen";
  /** True when the pointer landed on desktop chrome rather than wallpaper. */
  readonly overInteractiveChrome: boolean;
  preventDefault(): void;
  consume(): void;
}

export interface PointerStreamCtl {
  capture(): void;
}

export interface PointerStreamOpts {
  readonly capture?: boolean;
  readonly phase?: "capture";
  readonly family?: "mouse";
  readonly onDown?: (sample: PointerSample, control: PointerStreamCtl) => void;
  readonly onMove?: (sample: PointerSample) => void;
  readonly onUp?: (sample: PointerSample) => void;
  readonly onCancel?: (sample: PointerSample) => void;
  /** Fires when the pointer leaves the browser document. */
  readonly onLeave?: () => void;
  readonly onClick?: (sample: PointerSample) => void;
  readonly onContextMenu?: (sample: PointerSample) => void;
}
