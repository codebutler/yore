// host.ts — the transport-agnostic GUI capability.
//
// The toolkit (toolkit.ts) and apps (calc.ts) are written against THIS
// interface and never touch the DOM. A Host is the lower-level "syscall"
// surface: opaque integer handles, primitive props, plain-data events.
// Because the contract is primitives + plain records only, the same Host
// can be implemented over the real DOM (dom-host.ts), a Web Worker's
// postMessage channel, a ShadowRealm callable boundary, or a wasm import
// table — the app layer doesn't change.

/** Opaque control handle. The Host mints these; the toolkit only hands one
 *  back to the Host. Branded so a stray number can't pose as a handle. */
export type Handle = number & { readonly __brand: unique symbol };

/** Control kinds a Host knows how to instantiate. */
export type ControlKind = "window" | "box" | "grid" | "label" | "button";

/** Unsubscribe / teardown token returned by every listener registration. */
export type Dispose = () => void;

/** Primitive fields of a keyboard event — no live Event object crosses. */
export interface KeyPayload {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
}

/** Event name → payload. Payloads are plain data (void or records of
 *  primitives) so they survive any transport, not just same-realm DOM. */
export interface EventPayloads {
  click: void;
  key: KeyPayload;
}

export type EventName = keyof EventPayloads;

/** A key handler may return true to consume the key (preventDefault). */
export type EventHandler<K extends EventName> = (payload: EventPayloads[K]) => boolean | void;

export interface Host {
  /** Handle of the app's top-level container (its window body). */
  root(): Handle;
  create(kind: ControlKind): Handle;
  setText(h: Handle, text: string): void;
  setClass(h: Handle, classList: string): void;
  setStyle(h: Handle, prop: string, value: string): void;
  setTitle(h: Handle, title: string): void;
  append(parent: Handle, child: Handle): void;
  listen<K extends EventName>(h: Handle, event: K, handler: EventHandler<K>): Dispose;
  dispose(h: Handle): void;
}
