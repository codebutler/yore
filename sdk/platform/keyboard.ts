// Renderer-neutral keyboard broker capability.
//
// GUI layers only need semantic key values and a disposer. The browser
// keyboard broker registers its native event adapter separately, and pending
// handlers make registration order harmless during application startup.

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
  readonly composing: boolean;
  preventDefault(): void;
  /** Stop delivery to lower broker layers without suppressing the host default. */
  stopPropagation?(): void;
  consume(): void;
}

/** Context selected with the initial key-down route. Later samples retain this
 * value even if the browser focus/path changes before repeat or key-up. */
export type KeyInputContext = Readonly<Pick<KeyInput, "inText" | "inLocalControl">>;

/** Closed disposition for one keyboard sample. */
export interface KeyDispatchResult {
  readonly nativeDefault: "allow" | "suppress";
  readonly propagation: "continue" | "stop";
}

export type KeyHandler = (event: KeyInput) => boolean | void;
export type KeyboardTier = "global" | "semantic" | "transient";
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
  deliver(event: KeyInput): boolean | void;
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

interface PendingHandler {
  readonly name: string;
  readonly handler: KeyHandler;
  cancelled: boolean;
  dispose?: Dispose;
}

let broker: KeyboardBroker | null = null;
const pending = new Set<PendingHandler>();

export function registerKeyboardBroker(value: KeyboardBroker): void {
  broker = value;
  for (const request of pending) {
    if (!request.cancelled) request.dispose = value(request.name, request.handler);
  }
  pending.clear();
}

/** Reset the broker between tests without changing runtime registration semantics. */
export function resetKeyboardBrokerForTest(): void {
  broker = null;
  pending.clear();
}

export function pushKeyboardHandler(name: string, handler: KeyHandler): Dispose {
  if (broker) return broker(name, handler);
  const request: PendingHandler = { name, handler, cancelled: false };
  pending.add(request);
  return () => {
    request.cancelled = true;
    request.dispose?.();
    pending.delete(request);
  };
}
