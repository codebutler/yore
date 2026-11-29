/** DOM-shaped input event at the vendor worker boundary. The desktop and app
 * exchange plain input values; only this adapter manufactures browser events. */
export interface LegacyWorkerInputValues {
  readonly x?: number;
  readonly y?: number;
  readonly dx?: number;
  readonly dy?: number;
  readonly button?: number;
  readonly buttons?: number;
  readonly ctrl?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
  readonly meta?: boolean;
  readonly deltaY?: number;
  readonly deltaMode?: number;
  readonly detail?: number;
  readonly key?: string;
  readonly code?: string;
  readonly keyCode?: number;
  readonly charCode?: number;
  readonly location?: number;
  readonly repeat?: boolean;
}

export interface LegacyWorkerInputEventPolicy {
  readonly view: unknown;
  /** SDL1 consumers expect a fixed click detail; SDL2 uses the supplied value. */
  readonly detail: "one" | "reported";
  readonly offsets?: boolean;
  readonly wheel?: "delta" | "delta-mode";
  /** Executor reads the state; older SDL bundles expect the historical stub. */
  readonly modifierState?: "reported" | "none";
}

export function createLegacyWorkerInputEvent(
  type: string,
  data: LegacyWorkerInputValues,
  policy: LegacyWorkerInputEventPolicy,
  charCode?: number,
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const x = data.x || 0;
  const y = data.y || 0;
  const modifiers: Partial<Record<string, boolean>> = {
    Shift: !!data.shift,
    Control: !!data.ctrl,
    Alt: !!data.alt,
    Meta: !!data.meta,
  };
  Object.assign(event, {
    clientX: x,
    clientY: y,
    screenX: x,
    screenY: y,
    pageX: x,
    pageY: y,
    ...(policy.offsets ? { offsetX: x, offsetY: y } : {}),
    movementX: data.dx || 0,
    movementY: data.dy || 0,
    button: data.button || 0,
    buttons: data.buttons || 0,
    ctrlKey: !!data.ctrl,
    shiftKey: !!data.shift,
    altKey: !!data.alt,
    metaKey: !!data.meta,
    ...(policy.wheel ? { deltaY: data.deltaY || 0 } : {}),
    ...(policy.wheel === "delta-mode" ? { deltaMode: data.deltaMode ?? 0 } : {}),
    detail: policy.detail === "one" ? 1 : data.detail || 0,
    view: policy.view,
    relatedTarget: null,
    key: data.key,
    code: data.code,
    keyCode: charCode != null ? charCode : data.keyCode || 0,
    which: charCode != null ? charCode : data.keyCode || 0,
    charCode: charCode != null ? charCode : data.charCode || 0,
    location: data.location || 0,
    repeat: !!data.repeat,
    getModifierState: (key: string) =>
      policy.modifierState === "reported" ? !!modifiers[key] : false,
    preventDefault: () => {},
    stopPropagation: () => {},
  });
  return event;
}
