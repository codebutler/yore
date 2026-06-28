// gui-host.js — the HOST half of the realm GUI bridge.
//
// The whole app runs inside a ShadowRealm with no DOM. It builds and
// drives its UI by calling ONE function that crosses the callable
// boundary: `syscall(method, ...args)`. Only primitives and functions
// may cross that boundary, so the entire toolkit protocol is expressed
// in those terms — a retained-mode, GTK/WinForms-style API:
//
//   id = syscall('create', kind)          // kind: window|label|button|grid
//   syscall('set', id, prop, value)       // text / class / grid placement…
//   syscall('add', parentId, childId)     // pack child into parent
//   syscall('connect', id, signal, fn)    // 'clicked' / 'key' — fn crosses
//
// A control is an INTEGER handle (a primitive). The host keeps the
// handle→Element map; no Node, object, or event ever crosses back into
// the realm — when a DOM event fires the host extracts primitive fields
// (e.key, …) and invokes the realm's registered handler with those.
//
// This is the "system call" surface. The ergonomic object-oriented
// toolkit (Button/Label/Grid classes) lives INSIDE the realm, on top of
// these calls — see js/apps/calc/app.realm.js.
//
// `win`   — the owning cb-window (for setTitle + the key broker).
// `mount` — the element inside the window's shadow root to render into.

export function createGuiHost({ win, mount }) {
  /** @type {Map<number, Element>} */
  const handles = new Map();
  let nextId = 1;

  // Handle 0 is the app's top-level "window": it maps to the mount node
  // inside the shadow root. The realm creates its window widget and gets
  // this handle back, then packs everything into it.
  const ROOT = 0;
  handles.set(ROOT, mount);

  function el(id) {
    const node = handles.get(id);
    if (!node) throw new Error(`gui-host: unknown handle ${id}`);
    return node;
  }

  function create(kind) {
    let node;
    switch (kind) {
      case "window":
        // The top window is the pre-registered mount; hand back its handle
        // so set('title') / add(...) target the right place.
        return ROOT;
      case "label":
        node = document.createElement("div");
        break;
      case "button":
        node = document.createElement("button");
        break;
      case "grid":
        node = document.createElement("div");
        break;
      default:
        throw new Error(`gui-host: unknown control kind "${kind}"`);
    }
    const id = nextId++;
    handles.set(id, node);
    return id;
  }

  function set(id, prop, value) {
    if (id === ROOT && prop === "title") {
      win?.setTitle?.(String(value));
      return;
    }
    const node = el(id);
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
        /** @type {HTMLElement} */ (node).style.gridTemplateColumns =
          `repeat(${Number(value)}, 1fr)`;
        break;
      case "span":
        /** @type {HTMLElement} */ (node).style.gridColumn = `span ${Number(value)}`;
        break;
      default:
        throw new Error(`gui-host: unknown prop "${prop}"`);
    }
  }

  function add(parentId, childId) {
    el(parentId).appendChild(el(childId));
  }

  function connect(id, signal, fn) {
    if (signal === "clicked") {
      el(id).addEventListener("click", () => fn());
      return;
    }
    if (signal === "key") {
      // Route through the window's key broker. Only primitive fields of the
      // event cross into the realm; the boolean return decides consume.
      if (id !== ROOT) throw new Error("gui-host: 'key' connects to the window");
      win?.setKeyHandler?.((e) => !!fn(e.key, e.ctrlKey, e.metaKey, e.altKey));
      return;
    }
    throw new Error(`gui-host: unknown signal "${signal}"`);
  }

  // The single function that crosses the boundary into the realm.
  function syscall(method, ...args) {
    switch (method) {
      case "create":
        return create(args[0]);
      case "set":
        return set(args[0], args[1], args[2]);
      case "add":
        return add(args[0], args[1]);
      case "connect":
        return connect(args[0], args[1], args[2]);
      default:
        throw new Error(`gui-host: unknown syscall "${method}"`);
    }
  }

  return { syscall };
}
