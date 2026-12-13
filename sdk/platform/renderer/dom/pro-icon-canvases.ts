import { ICON_ASSETS, lagoonIconAsset } from "../icon-assets.ts";
import { decodeIconCommands, paintIconCommands } from "../icon-commands.mjs";
import { invalidateHostedDescendant } from "./compositor.ts";

const proAssets = new Map(
  Object.entries(ICON_ASSETS)
    .filter(([, path]) => path.endsWith(".picon"))
    .map(([name, path]) => [`px-${name}`, path]),
);
const observed = new WeakSet<Document | ShadowRoot>();
const artwork = new Map<string, Promise<ReturnType<typeof decodeIconCommands>>>();
const paths = new Map<string, Path2D>();
const themeRefreshers = new WeakMap<Document, Set<WeakRef<() => void>>>();

function isHtmlElement(node: Node): node is HTMLElement {
  return node.nodeType === 1 && (node as Element).namespaceURI === "http://www.w3.org/1999/xhtml";
}

function loadIcon(path: string, document: Document) {
  let pending = artwork.get(path);
  if (!pending) {
    pending = fetch(new URL(path, document.baseURI)).then(async (response) => {
      if (!response.ok) throw new Error(`Icon ${path}: HTTP ${String(response.status)}`);
      return decodeIconCommands(await response.text());
    });
    artwork.set(path, pending);
  }
  return pending;
}

function watchTheme(document: Document, refresh: () => void): void {
  let listeners = themeRefreshers.get(document);
  if (!listeners) {
    listeners = new Set();
    themeRefreshers.set(document, listeners);
    const registered = listeners;
    const observer = new MutationObserver(() => {
      for (const reference of registered) {
        const repaint = reference.deref();
        if (repaint) repaint();
        else registered.delete(reference);
      }
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-accent", "data-theme"],
    });
  }
  listeners.add(new WeakRef(refresh));
}

/** Retain ordinary DOM icon layout while painting Pro paths into visible canvases. */
export function observeProIconCanvases(root: Document | ShadowRoot): void {
  if (observed.has(root) || typeof MutationObserver === "undefined") return;
  observed.add(root);
  const owningDocument = root.nodeType === 9 ? (root as Document) : root.ownerDocument;
  if (!owningDocument) throw new Error("Icon root has no owning document");
  const document = owningDocument;
  const view = document.defaultView;
  if (!view) return;
  const windowView = view;
  const icons = new Map<HTMLElement, { canvas: HTMLCanvasElement; path: string; last: string }>();
  const resize =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver((entries) => {
          for (const entry of entries) draw(entry.target as HTMLElement);
        });

  function draw(element: HTMLElement): void {
    const icon = icons.get(element);
    if (!icon || !element.isConnected) return;
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const color = windowView.getComputedStyle(element).color;
    const scale = windowView.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(rect.width * scale));
    const height = Math.max(1, Math.round(rect.height * scale));
    const state = `${String(width)}x${String(height)}:${color}`;
    if (icon.last === state) return;
    icon.last = state;
    icon.canvas.width = width;
    icon.canvas.height = height;
    const context = icon.canvas.getContext("2d");
    if (!context) return;
    context.scale(width / rect.width, height / rect.height);
    context.fillStyle = color;
    void loadIcon(icon.path, document).then(
      (commands) => {
        if (icons.get(element) !== icon || icon.last !== state) return;
        paintIconCommands(
          commands,
          context,
          { left: 0, top: 0, width: rect.width, height: rect.height },
          (source) => {
            let path = paths.get(source);
            if (!path) {
              path = new Path2D(source);
              paths.set(source, path);
            }
            context.fill(path);
          },
          width / rect.width,
          height / rect.height,
        );
        invalidateHostedDescendant(icon.canvas);
      },
      (error: unknown) => {
        console.error(`[pro-icons] Unable to load ${icon.path}`, error);
      },
    );
  }

  const refreshAll = () => {
    for (const element of icons.keys()) draw(element);
  };
  if (root.nodeType !== 9) watchTheme(document, refreshAll);

  function sync(element: HTMLElement): void {
    const name = [...element.classList].find((item) => proAssets.has(item));
    const path = name ? proAssets.get(name) : undefined;
    const previous = icons.get(element);
    if (!path || !element.classList.contains("px-icon")) {
      if (previous) {
        resize?.unobserve(element);
        previous.canvas.remove();
        element.removeAttribute("data-pro-icon");
        icons.delete(element);
      }
      return;
    }
    if (previous?.path === path) {
      draw(element);
      return;
    }
    if (previous) {
      resize?.unobserve(element);
      previous.canvas.remove();
    }
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    Object.assign(canvas.style, { display: "block", width: "100%", height: "100%" });
    if (name && lagoonIconAsset(name)) canvas.style.opacity = "var(--lagoon-original, 1)";
    element.append(canvas);
    element.setAttribute("data-pro-icon", "");
    icons.set(element, { canvas, path, last: "" });
    resize?.observe(element);
    draw(element);
  }

  function scan(node: Node): void {
    if (node.nodeType !== 1) return;
    const element = node as Element;
    if (isHtmlElement(element) && element.classList.contains("px-icon")) sync(element);
    for (const candidate of element.querySelectorAll(".px-icon"))
      if (isHtmlElement(candidate)) sync(candidate);
  }

  function forget(node: Node): void {
    if (node.nodeType !== 1) return;
    const removed = [node, ...(node as Element).querySelectorAll(".px-icon")];
    for (const candidate of removed) {
      if (!isHtmlElement(candidate)) continue;
      const icon = icons.get(candidate);
      if (!icon) continue;
      resize?.unobserve(candidate);
      icon.canvas.remove();
      candidate.removeAttribute("data-pro-icon");
      icons.delete(candidate);
    }
  }

  if (root.nodeType === 9) scan((root as Document).documentElement);
  else for (const child of root.children) scan(child);
  const observer = new MutationObserver((changes) => {
    let refresh = false;
    for (const change of changes) {
      if (change.type === "childList") {
        for (const node of change.addedNodes) scan(node);
        for (const node of change.removedNodes) forget(node);
      } else if (isHtmlElement(change.target) && change.target.classList.contains("px-icon")) {
        sync(change.target);
      } else {
        refresh = true;
      }
    }
    if (refresh) refreshAll();
  });
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["class", "style", "data-accent", "disabled", "aria-selected", "aria-pressed"],
  });
  root.addEventListener(
    "pointerover",
    () => {
      refreshAll();
    },
    true,
  );
  root.addEventListener(
    "pointerout",
    () => {
      refreshAll();
    },
    true,
  );
  root.addEventListener(
    "focusin",
    () => {
      refreshAll();
    },
    true,
  );
  root.addEventListener(
    "focusout",
    () => {
      refreshAll();
    },
    true,
  );
}
