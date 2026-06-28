// dom-host.ts — a concrete Host backed by the real DOM.
//
// One of several possible Hosts (a Worker host, a ShadowRealm host, or a
// wasm-import host would implement the same interface). It keeps the
// handle→Element registry and is the only file in the toolkit stack that
// touches the DOM. In pc this is where it would render into a cb-window's
// shadow root and route 'key' through win.setKeyHandler; here it renders
// into a supplied mount element.

import type { Host, Handle, ControlKind, Dispose, EventName, EventHandler } from "./host.ts";

export class DomHost implements Host {
  private nodes = new Map<Handle, HTMLElement>();
  private nextId = 1;
  private rootHandle: Handle;

  constructor(
    private mount: HTMLElement,
    private onTitle?: (title: string) => void,
    // Optional key broker (e.g. a cb-window's setKeyHandler). When present,
    // window-level 'key' events route through it instead of a DOM listener —
    // so the host's focus/keyboard model owns key dispatch.
    private keyBroker?: { setKeyHandler?(fn: (e: KeyboardEvent) => boolean | void): void },
  ) {
    this.rootHandle = this.register(mount);
  }

  private register(el: HTMLElement): Handle {
    const handle = this.nextId++ as Handle;
    this.nodes.set(handle, el);
    return handle;
  }

  private el(handle: Handle): HTMLElement {
    const el = this.nodes.get(handle);
    if (!el) throw new Error(`DomHost: unknown handle ${handle}`);
    return el;
  }

  root(): Handle {
    return this.rootHandle;
  }

  create(kind: ControlKind): Handle {
    if (kind === "window") return this.rootHandle;
    const tag = kind === "button" ? "button" : "div";
    return this.register(this.mount.ownerDocument.createElement(tag));
  }

  setText(handle: Handle, text: string): void {
    this.el(handle).textContent = text;
  }

  setClass(handle: Handle, classList: string): void {
    this.el(handle).className = classList;
  }

  setStyle(handle: Handle, prop: string, value: string): void {
    this.el(handle).style.setProperty(prop, value);
  }

  setTitle(_handle: Handle, title: string): void {
    this.onTitle?.(title);
  }

  append(parent: Handle, child: Handle): void {
    this.el(parent).appendChild(this.el(child));
  }

  listen<K extends EventName>(handle: Handle, event: K, handler: EventHandler<K>): Dispose {
    const el = this.el(handle);
    if (event === "click") {
      const click = handler as EventHandler<"click">;
      const fn = (): void => {
        click(undefined);
      };
      el.addEventListener("click", fn);
      return () => el.removeEventListener("click", fn);
    }
    // 'key' — extract primitive fields; only those would cross a real boundary.
    const key = handler as EventHandler<"key">;
    if (this.keyBroker?.setKeyHandler) {
      this.keyBroker.setKeyHandler((e) =>
        key({ key: e.key, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey }),
      );
      return () => {};
    }
    el.tabIndex = 0;
    const fn = (e: KeyboardEvent): void => {
      const consumed = key({ key: e.key, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey });
      if (consumed) e.preventDefault();
    };
    el.addEventListener("keydown", fn);
    return () => el.removeEventListener("keydown", fn);
  }

  dispose(handle: Handle): void {
    const el = this.nodes.get(handle);
    if (el && el !== this.mount) el.remove();
    this.nodes.delete(handle);
  }

  /** App-teardown hook: drop every handle→Element reference. The window DOM
   *  is removed by the host's window manager; this releases the host's own
   *  refs so nothing pins the elements after the app quits. */
  destroy(): void {
    this.nodes.clear();
  }
}
