import type { DesktopKeyboardIngress, DesktopKeySample } from "../desktop-input-routing.ts";
import type { KeyDispatchResult, KeyInput } from "../keyboard.ts";
import { keySequenceKey } from "../keyboard.ts";
import type { KeyInputContext, KeyboardRegistrationPort } from "../keyboard.ts";
import { keySampleWithContextFrom } from "../browser-key-input.ts";
import { UiKeyboard } from "../ui-keyboard.ts";

export type BrowserKeyboardEventSource = Pick<
  EventTarget,
  "addEventListener" | "removeEventListener"
>;

export type BrowserKeyContextProvider = (
  event: KeyboardEvent,
  initialPath: readonly EventTarget[],
) => KeyInputContext;

export interface BrowserKeyboardBinding {
  readonly registrations: KeyboardRegistrationPort;
  current(): boolean;
  dispose(): void;
}

interface BindingRecord {
  readonly lane: ReturnType<UiKeyboard["createLane"]>;
  readonly context: BrowserKeyContextProvider;
  readonly target?: EventTarget;
  active: boolean;
}

const EMPTY_CONTEXT: KeyInputContext = Object.freeze({ inText: false });

function throwFailures(failures: readonly unknown[], message: string): void {
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, message);
}

/** One browser-window keyboard authority. Initial key-down chooses exact local
 * and desktop lanes; UiKeyboard owns the sequence through repeat/key-up. */
export class BrowserKeyboardComposition {
  readonly #source: BrowserKeyboardEventSource;
  readonly #keyboard = new UiKeyboard();
  readonly #locals = new Map<EventTarget, BindingRecord>();
  readonly #initialCalls = new Map<string, object>();
  readonly #keyDown = (event: Event) => {
    this.#route(event as KeyboardEvent, "down");
  };
  readonly #keyUp = (event: Event) => {
    this.#route(event as KeyboardEvent, "up");
  };
  readonly #blur = (event: Event) => {
    // Element blur does not bubble, but it still traverses a capture listener
    // on Window. Only loss of this composition's actual host is a session loss.
    if (event.target === this.#source) this.#cancelHostSession();
  };
  #routeDesktop: ((sample: DesktopKeySample) => KeyDispatchResult | null) | null = null;
  #delivery: (() => KeyDispatchResult) | null = null;
  readonly ingress: DesktopKeyboardIngress = {
    captureCancellation: (source) => this.#keyboard.captureCancellation(source),
    admitsText: (source) => this.#keyboard.admitsText(false, source),
    dispatch: (sample, source) => {
      if (this.#delivery && !source) return this.#delivery();
      const desktop = this.#desktop;
      if (!desktop || !this.#recordCurrent(desktop))
        return { nativeDefault: "suppress", propagation: "stop" };
      const focused = typeof document === "undefined" ? null : document.activeElement;
      const inText = focused
        ? focused instanceof HTMLInputElement ||
          focused instanceof HTMLTextAreaElement ||
          focused.hasAttribute("contenteditable")
        : false;
      return this.#keyboard.dispatch(
        {
          ...sample,
          ...sample.modifiers,
          inText,
          inMultilineText: focused
            ? focused instanceof HTMLTextAreaElement ||
              (focused instanceof HTMLElement && focused.isContentEditable)
            : false,
          preventDefault() {},
          stopPropagation() {},
          consume() {},
        },
        sample.kind === "down" && !sample.repeat ? { lanes: [desktop.lane] } : undefined,
        source,
      );
    },
  };

  /** Whether a menu has every key: text that comes meanwhile is nobody's. */
  holdsEveryKey(): boolean {
    return this.#keyboard.holdsEveryKey();
  }

  /** Whether that menu is still open: only then is text composed for nobody. */
  hasOpenMenu(): boolean {
    return this.#keyboard.hasOpenMenu();
  }

  routeDesktop(route: (sample: DesktopKeySample) => KeyDispatchResult | null): () => void {
    if (this.#routeDesktop) throw new Error("Browser desktop router is already attached");
    this.#routeDesktop = route;
    return () => {
      if (this.#routeDesktop === route) this.#routeDesktop = null;
    };
  }

  #dispatch(input: KeyInput, initial?: Parameters<UiKeyboard["dispatch"]>[1]): void {
    if (!this.#routeDesktop) {
      this.#keyboard.dispatch(input, initial);
      return;
    }
    const previous = this.#delivery;
    this.#delivery = () => this.#keyboard.dispatch(input, initial);
    try {
      this.#routeDesktop({
        ...input,
        modifiers: { shift: input.shift, alt: input.alt, ctrl: input.ctrl, meta: input.meta },
      });
    } finally {
      this.#delivery = previous;
    }
  }

  #desktop: BindingRecord | null = null;
  #disposed = false;

  constructor(source: BrowserKeyboardEventSource) {
    this.#source = source;
    const installed: [type: string, listener: EventListener][] = [];
    try {
      source.addEventListener("keydown", this.#keyDown, true);
      installed.push(["keydown", this.#keyDown]);
      source.addEventListener("keyup", this.#keyUp, true);
      installed.push(["keyup", this.#keyUp]);
      source.addEventListener("blur", this.#blur, true);
      installed.push(["blur", this.#blur]);
    } catch (error) {
      const failures: unknown[] = [error];
      for (const [type, listener] of installed.reverse()) {
        try {
          source.removeEventListener(type, listener, true);
        } catch (cleanupError) {
          failures.push(cleanupError);
        }
      }
      try {
        this.#keyboard.dispose();
      } catch (cleanupError) {
        failures.push(cleanupError);
      }
      throwFailures(failures, "Browser keyboard construction failed");
    }
  }

  bindDesktop(context: BrowserKeyContextProvider): BrowserKeyboardBinding {
    this.#assertLive();
    if (this.#desktop?.active) throw new Error("Browser desktop keyboard lane is already bound");
    const record: BindingRecord = {
      lane: this.#keyboard.createLane("browser-desktop"),
      context,
      active: true,
    };
    this.#desktop = record;
    return this.#binding(record);
  }

  bindLocal(target: EventTarget, context: BrowserKeyContextProvider): BrowserKeyboardBinding {
    this.#assertLive();
    if (!this.#desktop?.active)
      throw new Error("Browser local keyboard lane requires a desktop lane");
    if (this.#locals.get(target)?.active)
      throw new Error("Browser local keyboard target is already bound");
    const record: BindingRecord = {
      lane: this.#keyboard.createLane("browser-local"),
      context,
      target,
      active: true,
    };
    this.#locals.set(target, record);
    return this.#binding(record);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const failures: unknown[] = [];
    try {
      this.#source.removeEventListener("keydown", this.#keyDown, true);
    } catch (error) {
      failures.push(error);
    }
    try {
      this.#source.removeEventListener("keyup", this.#keyUp, true);
    } catch (error) {
      failures.push(error);
    }
    try {
      this.#source.removeEventListener("blur", this.#blur, true);
    } catch (error) {
      failures.push(error);
    }
    this.#initialCalls.clear();
    if (this.#desktop) this.#desktop.active = false;
    for (const record of this.#locals.values()) record.active = false;
    this.#desktop = null;
    this.#locals.clear();
    try {
      this.#keyboard.dispose();
    } catch (error) {
      failures.push(error);
    }
    throwFailures(failures, "Browser keyboard disposal failed");
  }

  #binding(record: BindingRecord): BrowserKeyboardBinding {
    return Object.freeze({
      registrations: record.lane.registrations,
      current: () => this.#recordCurrent(record),
      dispose: () => {
        this.#retire(record);
      },
    });
  }

  #retire(record: BindingRecord): void {
    if (!record.active) return;
    record.active = false;
    if (record.target === undefined) {
      if (this.#desktop === record) this.#desktop = null;
    } else if (this.#locals.get(record.target) === record) {
      this.#locals.delete(record.target);
    }
    record.lane.retire();
  }

  #recordCurrent(record: BindingRecord): boolean {
    if (this.#disposed || !record.active || !record.lane.current()) return false;
    return record.target === undefined
      ? this.#desktop === record
      : this.#locals.get(record.target) === record;
  }

  #route(event: KeyboardEvent, kind: "down" | "up"): void {
    if (this.#disposed) return;
    // Browser accelerators and automation can surface an unidentifiable key
    // transition. It cannot own a key sequence, so leave it to the browser.
    if (!event.key && !event.code) return;
    if (kind === "down" && !event.repeat) {
      const key = keySequenceKey(event);
      const operation = {};
      this.#initialCalls.set(key, operation);
      try {
        const path = Object.freeze([...event.composedPath()]);
        const desktop = this.#desktop;
        if (!desktop || !this.#recordCurrent(desktop)) return;
        let local: BindingRecord | null = null;
        for (const target of path) {
          const candidate = this.#locals.get(target);
          if (!candidate || !this.#recordCurrent(candidate)) continue;
          local = candidate;
          break;
        }
        const contextOwner = local ?? desktop;
        const context = contextOwner.context(event, path);
        // Context selection is observable. Never attribute this sample to a
        // lane or same-key operation replaced by the provider callback.
        if (this.#initialCalls.get(key) !== operation) return;
        if (!this.#recordCurrent(desktop)) return;
        if (local && !this.#recordCurrent(local)) return;
        this.#dispatch(keySampleWithContextFrom(event, kind, context), {
          lanes: local ? [local.lane, desktop.lane] : [desktop.lane],
        });
      } finally {
        if (this.#initialCalls.get(key) === operation) this.#initialCalls.delete(key);
      }
      return;
    }
    // The exact sequence already owns its lanes and initial context. This path
    // deliberately does not inspect composedPath or a current focus provider.
    this.#dispatch(keySampleWithContextFrom(event, kind, EMPTY_CONTEXT));
  }

  #cancelHostSession(): void {
    if (this.#disposed) return;
    // Context providers are observable and may still be choosing a route.
    // Invalidate every such attempt before exact route cancellation callbacks.
    this.#initialCalls.clear();
    this.#keyboard.cancelSequences();
  }

  #assertLive(): void {
    if (this.#disposed) throw new Error("Browser keyboard composition is disposed");
  }
}
