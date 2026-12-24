// Renderer-neutral keyboard broker capability.
//
// GUI layers receive an exact registration port from their composition owner;
// this leaf defines only finite values and receipt types.

export type Dispose = () => void;

/** The shared closed keyboard value delivered to every broker handler. */
export interface KeyInput {
  readonly kind: "down" | "up";
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
  readonly location: number;
  readonly repeat: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly inText: boolean;
  readonly inLocalControl?: boolean;
  /** In a multi-line text control, where Enter types a new line. */
  readonly inMultilineText?: boolean;
  readonly composing: boolean;
  preventDefault(): void;
  /** Stop delivery to lower broker layers without suppressing the host default. */
  stopPropagation?(): void;
  consume(): void;
}

/** Context selected with the initial key-down route. Later samples retain this
 * value even if the browser focus/path changes before repeat or key-up. */
export type KeyInputContext = Readonly<
  Pick<KeyInput, "inText" | "inLocalControl" | "inMultilineText">
>;

/** Closed disposition for one keyboard sample. */
export interface KeyDispatchResult {
  readonly nativeDefault: "allow" | "suppress";
  readonly propagation: "continue" | "stop";
}

export type KeyHandler = (event: KeyInput) => boolean | undefined;
/** Who hears a key first. `first`: a mode over the whole desktop, before every
 *  menu and dialog. `transient`: what is open (a menu, a dialog, a drag).
 *  `semantic`: the focused widget and its window. `global`: the desktop. */
export type KeyboardTier = "global" | "semantic" | "transient" | "first";
export type KeySequenceCancellationReason =
  | "host-cancelled"
  | "keyboard-disposed"
  | "registration-disposed"
  | "replaced"
  | "delivery-failed"
  | "terminal-blocked"
  | "route-invalidated";
export interface KeySequenceIdentity {
  readonly code: string;
  readonly key: string;
  readonly keyCode: number;
  readonly location: number;
}

/** Stable physical sequence key shared by ingress admission and UiKeyboard. */
export function keySequenceKey(
  event: Pick<KeyInput, "code" | "key" | "keyCode" | "location">,
): string {
  return JSON.stringify(
    event.code
      ? ["code", event.code, event.location]
      : ["fallback", event.key, event.keyCode, event.location],
  );
}
export interface KeySequenceRoute {
  deliver(event: KeyInput): boolean | undefined;
  cancel(reason: KeySequenceCancellationReason): void;
}
/** Exact lifetime of one route returned by one sequence factory invocation. */
export interface KeySequenceRouteLease {
  /** Whether this exact route may still receive a sample. */
  current(): boolean;
  /** Retire only this route; already captured peer routes remain owned by the sequence. */
  retire(): void;
}
export type KeySequenceRouteFactory = (
  identity: KeySequenceIdentity,
  lease: KeySequenceRouteLease,
) => KeySequenceRoute;
export interface KeyboardRegistrationOptions {
  readonly tier?: KeyboardTier;
  /** Optional explicit key allowlist this handler claims (used by worker grabs). */
  readonly keys?: readonly string[] | "all";
  /** Only with `keys: "all"`: what had every key has closed, and this keeps the
   *  keys that still come for it from the widget behind it. Text that an input
   *  method begins to compose now is that widget's (`UiKeyboard.hasOpenMenu`). */
  readonly late?: boolean;
  /** The handler wants the key alone: its text still goes to the focused
   *  widget, which sends both on (a remote screen). Without it, the text of a
   *  key the handler took goes nowhere. */
  readonly keepsText?: boolean;
  /** Only with `tier: "first"`: while it is registered, a new key goes to the
   *  `first` handlers and then straight to the focused widget. What is open
   *  under the mode (a menu's type-to-find, a dialog's Enter) and the
   *  desktop's own shortcuts hear nothing. */
  readonly exclusive?: boolean;
}
export type KeyboardBroker = (
  name: string,
  handler: KeyHandler,
  options?: KeyboardRegistrationOptions,
) => Dispose;
export type RouteAwareKeyboardBroker = (
  name: string,
  factory: KeySequenceRouteFactory,
  options?: KeyboardRegistrationOptions,
) => Dispose;

/** Registration-only view of one keyboard routing lane. Sequence ingress stays
 * with the owning UiKeyboard. */
export interface KeyboardRegistrationPort {
  readonly push: KeyboardBroker;
  readonly pushRoute: RouteAwareKeyboardBroker;
}

/** Exact registration lane owned by one UiKeyboard instance. */
export interface KeyboardRegistrationLane {
  readonly registrations: KeyboardRegistrationPort;
  current(): boolean;
  retire(): void;
}

/** Ordered registration lanes consulted only by an initial non-repeat down. */
export interface KeyDispatchInitialPlan {
  readonly lanes: readonly KeyboardRegistrationLane[];
}
