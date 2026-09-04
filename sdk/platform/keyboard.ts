// Renderer-neutral keyboard broker capability.
//
// GUI layers only need semantic key values and a disposer. The browser
// keyboard broker registers its native event adapter separately, and pending
// handlers make registration order harmless during application startup.

export type Dispose = () => void;

export interface KeyInput {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
}

export type KeyHandler = (event: KeyInput) => boolean | void;
export type KeyboardBroker = (name: string, handler: KeyHandler) => Dispose;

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
