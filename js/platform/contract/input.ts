// Input contract — the pointer / keyboard / viewport mechanics a platform target
// provides. The pc-os/{pointer,keyboard,viewport} facades (compartment-facing)
// delegate to the active platform's InputHost. DOM impl: js/platform/dom/input/.
// Type-only (DOM-banned at the value level).
//
// The payload types are DEFINED here (the contract owns its vocabulary); the DOM
// engines + the facades import them — the arrow points dom/facade → contract.
// Every field is a scalar / string id / inert callback, so the host→compartment
// seam carries no DOM event, Element, Node, or host object: the projection from
// raw host events to these frozen shapes happens inside the DOM engine.

// ── Viewport ──────────────────────────────────────────────────────────────────

/** Viewport dimensions in CSS pixels. */
export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

// ── Pointer (drag + marquee) ────────────────────────────────────────────────

/** Position + motion snapshot during a drag operation. All fields are numbers. */
export interface DragPoint {
  /** Current pointer position (CSS px, viewport origin). */
  readonly x: number;
  readonly y: number;
  /** Delta from start position (CSS px). */
  readonly dx: number;
  readonly dy: number;
  /** Position where the gesture began. */
  readonly startX: number;
  readonly startY: number;
}

/** Bounding rectangle of the active marquee selection band (CSS px). */
export interface MarqueeRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * A hit-test target for marquee selection.
 *
 * The chrome reads its own icon element rects via the BoxHandle it holds,
 * then passes plain {left,top,right,bottom} numbers here — never a DOMRect or
 * DOM Node. The engine coerces all four fields to Number() before storing, so a
 * malicious getter returning a host object is defanged before intersection math.
 */
export interface MarqueeTarget {
  /** Opaque string id returned in the hit-set (e.g. the desktop-icon id). */
  id: string;
  /** Axis-aligned bounding rect in viewport coordinates (CSS px). */
  rect: { left: number; top: number; right: number; bottom: number };
}

/** Options for {@link InputHost.beginDrag}. */
export interface DragOpts {
  /** Numeric pointerId from the SynthEvent the chrome's onPointerDown received. */
  pointerId: number;
  /** Starting position from the SynthEvent (CSS px). */
  startX: number;
  startY: number;
  /** Movement threshold before the drag fires onStart. Default 3. */
  thresholdPx?: number;
  /**
   * Optional snap grid (CSS px). When set the reported x/y snap to the nearest
   * cell boundary (mirrors v1 snapCell / _ref wireMarquee snapping).
   */
  snapPx?: number;
  /**
   * Called once the threshold is exceeded — before the first onMove. Use to
   * initiate visual drag chrome. Not called if the gesture is cancelled before
   * the threshold.
   */
  onStart?(p: DragPoint): void;
  /** Called for every pointermove after the threshold. */
  onMove(p: DragPoint): void;
  /** Called on pointerup. `p` is the final position. */
  onEnd(p: DragPoint): void;
  /** Called on pointercancel — treat as if the drag never happened. */
  onCancel?(): void;
}

/** Options for {@link InputHost.beginMarquee}. */
export interface MarqueeOpts {
  startX: number;
  startY: number;
  /** Movement threshold before the marquee band appears. Default 3. */
  thresholdPx?: number;
  /** Snap grid for the marquee corners. Default off. */
  snapPx?: number;
  /**
   * Returns the current target list on each tick. Called host-side so the chrome
   * can supply icon rects it reads off its own BoxHandles.
   */
  targets(): MarqueeTarget[];
  /**
   * Called each pointermove with the current selection rect and hit ids. The
   * host paints the visual band; the chrome receives only numbers + id strings.
   */
  onUpdate(rect: MarqueeRect, hitIds: string[]): void;
  /** Called once on pointerup with the final hit id set. */
  onEnd(hitIds: string[]): void;
}

// ── Keyboard broker ───────────────────────────────────────────────────────────

/**
 * What app key handlers receive — plain frozen data, no DOM references. The
 * engine projects a raw KeyboardEvent into this shape before calling any
 * handler. The exposed fields mirror the KeyboardEvent properties apps need for
 * shortcut matching; nothing with .ownerDocument / .view / .target is included.
 * This is the ONLY shape that crosses the host→compartment seam for keyboard.
 */
export interface KeyEvent {
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
  readonly repeat: boolean;
  readonly isComposing: boolean;
}

// ── The host interface ──────────────────────────────────────────────────────

/**
 * The host input SOURCE a platform target provides — viewport + pointer + the
 * capture-phase keydown stream. POLICY built on these (the keyboard broker's
 * handler stack + per-window routing) lives in the agnostic layer
 * (js/runtime/input/keyboard-broker.ts), NOT here. (beginDrag/beginMarquee are
 * the pointer drag/marquee state machines — still bundled here; their
 * source/policy split is a later step.)
 */
export interface InputHost {
  // Viewport.
  /** Current viewport size (CSS px). */
  viewportSize(): ViewportSize;
  /** Register a resize callback; returns a cancel fn. `cb` gets a frozen size. */
  onViewportResize(cb: (s: ViewportSize) => void): () => void;

  // Pointer.
  /** Begin a pointer drag session. Returns a cancel fn (tears down listeners). */
  beginDrag(opts: DragOpts): () => void;
  /** Begin a rubber-band marquee selection. Returns a cancel fn. */
  beginMarquee(opts: MarqueeOpts): () => void;

  // Keyboard source.
  /** Subscribe to the global capture-phase keydown stream. Each event is projected
   *  to an inert KeyEvent and passed to `cb`; returning `true` consumes it
   *  (preventDefault host-side). Returns an unsubscribe fn. The agnostic broker
   *  calls this once. */
  onKeyDown(cb: (e: KeyEvent) => boolean): () => void;
  /** True when focus is in a text input where the user is typing (activeElement read). */
  isTextInput(e?: KeyEvent): boolean;
}
