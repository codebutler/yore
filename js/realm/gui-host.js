// gui-host.js — the HOST half of the realm GUI bridge.
//
// The whole app runs inside a ShadowRealm with no DOM. It builds and
// drives its UI by calling ONE function that crosses the callable
// boundary: `syscall(method, ...args)`. Only primitives and functions
// may cross that boundary, so the entire toolkit protocol is expressed
// in those terms — a retained-mode, GTK/WinForms-style API. The exact
// signatures live in js/types/realm-gui.d.ts (RealmGuiCalls / RealmSyscall)
// and are type-checked on both sides.
//
//   id = syscall('create', kind)          // kind: window|label|button|grid
//   syscall('set', id, prop, value)       // text / class / grid placement…
//   syscall('add', parentId, childId)     // pack child into parent
//   syscall('connectClick', id, fn)       // fn crosses as a function
//   syscall('connectKey', id, fn)         // window-level key broker
//
// A control is an INTEGER handle (a RealmHandle). The host keeps the
// handle→Element map; no Node, object, or event ever crosses back into
// the realm — when a DOM event fires the host extracts primitive fields
// (e.key, …) and invokes the realm's registered handler with those.
//
// `win`   — the owning cb-window (for setTitle + the key broker).
// `mount` — the element inside the window's shadow root to render into.

/**
 * @param {{ win: HTMLElement, mount: HTMLElement }} opts
 * @returns {{ syscall: RealmSyscall }}
 */
export function createGuiHost({ win, mount }) {
  /** @type {Map<RealmHandle, Element>} */
  const handles = new Map();
  let nextId = 1;

  // Handle 0 is the app's top-level "window": it maps to the mount node
  // inside the shadow root. The realm creates its window widget and gets
  // this handle back, then packs everything into it.
  const ROOT = /** @type {RealmHandle} */ (0);
  handles.set(ROOT, mount);

  /** @param {RealmHandle} id */
  function el(id) {
    const node = handles.get(id);
    if (!node) throw new Error(`gui-host: unknown handle ${id}`);
    return node;
  }

  // The host capability table. Typed as RealmGuiCalls so tsc checks every
  // method against the shared protocol — the realm calls these by name.
  /** @type {RealmGuiCalls} */
  const calls = {
    create(kind) {
      // The top window is the pre-registered mount; hand back its handle
      // so set('title') / add(...) target the right place.
      if (kind === "window") return ROOT;
      const node =
        kind === "button" ? document.createElement("button") : document.createElement("div");
      const id = /** @type {RealmHandle} */ (nextId++);
      handles.set(id, node);
      return id;
    },

    set(id, prop, value) {
      if (prop === "title") {
        win.setTitle?.(String(value));
        return;
      }
      const node = /** @type {HTMLElement} */ (el(id));
      switch (prop) {
        case "text":
          node.textContent = String(value);
          break;
        case "class":
          node.className = String(value);
          break;
        case "pending": // toggle the operator-active highlight
          node.classList.toggle("is-pending", !!value);
          break;
        case "gridColumns":
          node.style.gridTemplateColumns = `repeat(${Number(value)}, 1fr)`;
          break;
        case "span":
          node.style.gridColumn = `span ${Number(value)}`;
          break;
        default:
          throw new Error(`gui-host: unknown prop "${prop}"`);
      }
    },

    add(parent, child) {
      el(parent).appendChild(el(child));
    },

    connectClick(id, fn) {
      el(id).addEventListener("click", () => fn());
    },

    connectKey(id, fn) {
      // Route through the window's key broker. Only primitive fields of the
      // event cross into the realm; the boolean return decides consume.
      if (id !== ROOT) throw new Error("gui-host: connectKey targets the window");
      win.setKeyHandler?.((e) => fn(e.key, e.ctrlKey, e.metaKey, e.altKey));
    },
  };

  // The single function that crosses the boundary. Typed RealmSyscall so
  // callers get per-method arg/return inference; the one `any` cast is the
  // variadic dispatch trampoline (calls[method] is checked above).
  /** @type {RealmSyscall} */
  const syscall = (method, ...args) => /** @type {any} */ (calls)[method](...args);

  return { syscall };
}
