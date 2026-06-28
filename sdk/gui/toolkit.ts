// toolkit.ts — the proper retained-mode GUI toolkit.
//
// A small, typed widget library on top of the Host capability (host.ts):
// strongly-typed signals, a tiny reactive State for data binding, layout
// containers, and lifecycle/disposal. Apps subclass nothing — they compose
// Window/Label/Button/Grid and bind reactive state. Everything is
// transport-agnostic: swap the Host, the app is unchanged.

import type { Host, Handle, Dispose, EventName, EventHandler, EventPayloads } from "./host.ts";

// ── Reactive state ───────────────────────────────────────────────────
/** A read-only reactive value: current value + change subscription. */
export interface Readable<T> {
  get(): T;
  subscribe(listener: (value: T) => void): Dispose;
}

/** A mutable reactive value. `subscribe` fires immediately with the
 *  current value, so bindings render once on attach. */
export class State<T> implements Readable<T> {
  private listeners = new Set<(value: T) => void>();
  constructor(private value: T) {}
  get(): T {
    return this.value;
  }
  set(value: T): void {
    if (value === this.value) return;
    this.value = value;
    for (const fn of this.listeners) fn(value);
  }
  subscribe(listener: (value: T) => void): Dispose {
    this.listeners.add(listener);
    listener(this.value);
    return () => this.listeners.delete(listener);
  }
}

/** Derive a read-only value from another (e.g. pendingOp → isThisOpActive). */
export function map<T, U>(source: Readable<T>, fn: (value: T) => U): Readable<U> {
  return {
    get: () => fn(source.get()),
    subscribe: (listener) => source.subscribe((value) => listener(fn(value))),
  };
}

// ── Widgets ──────────────────────────────────────────────────────────
export class Widget {
  protected disposers: Dispose[] = [];
  private classes = new Set<string>();
  constructor(
    protected host: Host,
    readonly handle: Handle,
  ) {}

  private flushClasses(): void {
    this.host.setClass(this.handle, [...this.classes].join(" "));
  }

  /** Add one or more space-separated class names. */
  cls(...names: string[]): this {
    for (const group of names) {
      for (const name of group.split(/\s+/)) if (name) this.classes.add(name);
    }
    this.flushClasses();
    return this;
  }

  toggleClass(name: string, on: boolean): this {
    if (on) this.classes.add(name);
    else this.classes.delete(name);
    this.flushClasses();
    return this;
  }

  /** Reactive class: present iff the source is true. */
  bindClass(name: string, source: Readable<boolean>): this {
    this.disposers.push(source.subscribe((on) => this.toggleClass(name, on)));
    return this;
  }

  style(prop: string, value: string): this {
    this.host.setStyle(this.handle, prop, value);
    return this;
  }

  on<K extends EventName>(event: K, handler: EventHandler<K>): this {
    this.disposers.push(this.host.listen(this.handle, event, handler));
    return this;
  }

  /** Pack a child widget; returns the CHILD for fluent construction. */
  add<W extends Widget>(child: W): W {
    this.host.append(this.handle, child.handle);
    this.disposers.push(() => child.dispose());
    return child;
  }

  dispose(): void {
    for (const d of this.disposers) d();
    this.disposers = [];
    this.host.dispose(this.handle);
  }
}

export class Window extends Widget {
  constructor(host: Host) {
    super(host, host.create("window"));
  }
  title(text: string): this {
    this.host.setTitle(this.handle, text);
    return this;
  }
  onKey(handler: EventHandler<"key">): this {
    return this.on("key", handler);
  }
}

export class Label extends Widget {
  constructor(host: Host) {
    super(host, host.create("label"));
  }
  text(value: string): this {
    this.host.setText(this.handle, value);
    return this;
  }
  /** Reactive text: re-renders whenever the source changes. */
  bindText(source: Readable<string>): this {
    this.disposers.push(source.subscribe((value) => this.host.setText(this.handle, value)));
    return this;
  }
}

export class Button extends Widget {
  constructor(host: Host, label?: string) {
    super(host, host.create("button"));
    if (label !== undefined) this.host.setText(this.handle, label);
  }
  onClick(handler: () => void): this {
    return this.on("click", handler);
  }
}

export class Grid extends Widget {
  constructor(host: Host, columns: number) {
    super(host, host.create("grid"));
    this.host.setStyle(this.handle, "display", "grid");
    this.host.setStyle(this.handle, "grid-template-columns", `repeat(${columns}, 1fr)`);
  }
  /** Make a child span N columns; returns the child for chaining. */
  span<W extends Widget>(child: W, columns: number): W {
    this.host.setStyle(child.handle, "grid-column", `span ${columns}`);
    return child;
  }
}

/** Payload type re-exports so apps can name handler params. */
export type { EventPayloads };
