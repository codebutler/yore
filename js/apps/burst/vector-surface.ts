// DOM-free SVG construction for Burst's renderer.
//
// render.ts intentionally speaks a very small, structural SVG API. This
// module supplies that API and snapshots the resulting tree into the
// renderer-neutral VectorCanvas contract. Keeping the mutable adapter here
// means render.ts can retain its familiar append/setAttribute code while the
// actual canvas state remains plain data.

import type {
  VectorCanvasHit,
  VectorCanvasState,
  VectorCanvasSvgAttributes,
  VectorCanvasSvgNode,
  VectorCanvasSvgTag,
} from "../../../sdk/platform/renderer/vector-canvas-contract.ts";

type AttributeValue = string | number;

/** The structural element shape consumed by render.ts. */
export interface VectorSurfaceElement {
  appendChild(child: unknown): void;
  setAttribute(name: string, value: string): void;
  setAttributeNS(namespace: string, name: string, value: string): void;
  replaceChildren(...children: unknown[]): void;
  textContent: string | null;
  readonly dataset: Record<string, string | undefined>;
}

/** A document-fragment adapter used by render.ts's two-pass builders. */
export interface VectorSurfaceFragment {
  appendChild(child: unknown): void;
  replaceChildren(...children: unknown[]): void;
  readonly children: readonly VectorSurfaceElement[];
}

/** A semantic SVG root that can be passed as renderDoc/drawSelection output. */
export interface VectorSurfaceRoot extends VectorSurfaceElement {
  readonly nodes: readonly VectorCanvasSvgNode[];
  readonly width: number;
  readonly height: number;
  readonly viewBox: string | null;
}

/** Builder and roots for one content/overlay pair. */
export interface VectorSurfaceBuilder {
  el(name: string, attrs: Record<string, AttributeValue>): VectorSurfaceElement;
  createFragment(): VectorSurfaceFragment;
  readonly content: VectorSurfaceRoot;
  readonly overlay: VectorSurfaceRoot;
  state(options?: VectorSurfaceStateOptions): VectorCanvasState;
}

export interface VectorSurfaceStateOptions {
  readonly width?: number;
  readonly height?: number;
  readonly cursor?: VectorCanvasState["cursor"];
  readonly textEditor?: VectorCanvasState["textEditor"];
}

const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";

function svgTag(name: string): VectorCanvasSvgTag {
  switch (name) {
    case "g":
    case "defs":
    case "linearGradient":
    case "radialGradient":
    case "stop":
    case "filter":
    case "feDropShadow":
    case "feGaussianBlur":
    case "feColorMatrix":
    case "feComponentTransfer":
    case "feFuncR":
    case "feFuncG":
    case "feFuncB":
    case "clipPath":
    case "mask":
    case "rect":
    case "circle":
    case "ellipse":
    case "line":
    case "path":
    case "polygon":
    case "polyline":
    case "text":
    case "tspan":
    case "image":
      return name;
    default:
      throw new RangeError(`Unsupported vector-canvas SVG tag: ${name}`);
  }
}

function numberValue(value: AttributeValue): number | undefined {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function copyAttributes(
  source: Readonly<Record<string, AttributeValue>>,
): VectorCanvasSvgAttributes {
  const target: {
    -readonly [K in keyof VectorCanvasSvgAttributes]?: VectorCanvasSvgAttributes[K];
  } = {};
  const names = [
    "x",
    "y",
    "x1",
    "y1",
    "x2",
    "y2",
    "cx",
    "cy",
    "r",
    "rx",
    "ry",
    "width",
    "height",
    "d",
    "points",
    "viewBox",
    "fill",
    "stroke",
    "stroke-width",
    "stroke-linecap",
    "stroke-linejoin",
    "opacity",
    "fill-opacity",
    "stroke-opacity",
    "transform",
    "preserveAspectRatio",
    "font-family",
    "font-size",
    "font-weight",
    "text-anchor",
    "dominant-baseline",
    "href",
    "id",
    "in",
    "stdDeviation",
    "flood-color",
    "flood-opacity",
    "result",
    "type",
    "values",
    "slope",
    "fill-rule",
    "stroke-dasharray",
    "clip-path",
    "mask",
    "dy",
    "offset",
    "gradientUnits",
    "gradientTransform",
    "stop-color",
    "stop-opacity",
    "filterUnits",
    "filter",
    "color-interpolation-filters",
  ] as const satisfies readonly (keyof VectorCanvasSvgAttributes)[];
  for (const name of names) {
    const value = source[name];
    if (value !== undefined) target[name] = value;
  }
  return target;
}

function semanticHit(
  dataset: Readonly<Record<string, string | undefined>>,
): VectorCanvasHit | undefined {
  const handle = dataset.handle;
  // The key is intentionally the original compass direction (nw, n, ...),
  // so a driver can feed it straight into Burst's resize math.
  if (handle) return { key: handle, kind: "handle" };
  if (dataset.rotate) return { key: "rotate", kind: "rotate" };

  const anchor = dataset.anchor;
  if (anchor !== undefined && /^\d+$/.test(anchor)) {
    return { key: anchor, kind: "anchor", anchor: Number(anchor) };
  }

  const hpt = dataset.hpt;
  if (hpt !== undefined) {
    const match = /^(\d+):([12])$/.exec(hpt);
    if (match) {
      const index = Number(match[1]);
      const which = Number(match[2]);
      if (which === 1 || which === 2) {
        return { key: hpt, kind: "control", hpt: { index, which } };
      }
    }
  }
  return undefined;
}

interface SnapshotSource {
  readonly tag: VectorCanvasSvgTag;
  readonly attrs: Record<string, AttributeValue>;
  readonly dataset: Record<string, string | undefined>;
  readonly children: VectorElement[];
  text: string | null;
}

function isElement(value: unknown): value is VectorElement {
  return value instanceof VectorElement;
}

function isFragment(value: unknown): value is VectorFragment {
  return value instanceof VectorFragment;
}

function childrenOf(values: readonly unknown[]): VectorElement[] {
  const result: VectorElement[] = [];
  for (const value of values) {
    if (isElement(value)) result.push(value);
    else if (isFragment(value)) result.push(...value.children);
  }
  return result;
}

class VectorElement implements VectorSurfaceElement {
  readonly #source: SnapshotSource;

  constructor(tag: VectorCanvasSvgTag, attrs: Record<string, AttributeValue>) {
    this.#source = {
      tag,
      attrs: { ...attrs },
      dataset: {},
      children: [],
      text: null,
    };
  }

  get dataset(): Record<string, string | undefined> {
    return this.#source.dataset;
  }

  get textContent(): string | null {
    return this.#source.text;
  }

  set textContent(value: string | null) {
    this.#source.text = value;
    this.#source.children.length = 0;
  }

  appendChild(child: unknown): void {
    if (isElement(child)) this.#source.children.push(child);
    else if (isFragment(child)) this.#source.children.push(...child.children);
  }

  setAttribute(name: string, value: string): void {
    this.#source.attrs[name] = value;
  }

  setAttributeNS(namespace: string, name: string, value: string): void {
    // The only namespaced attribute emitted by Burst is xlink:href.  SVG 2
    // also accepts the unprefixed spelling, which is what the value contract
    // carries, so namespace identity does not need to escape into the state.
    if (namespace === XLINK_NAMESPACE && name === "href") {
      this.#source.attrs.href = value;
      return;
    }
    this.setAttribute(name, value);
  }

  replaceChildren(...children: unknown[]): void {
    this.#source.children.splice(0, this.#source.children.length, ...childrenOf(children));
    this.#source.text = null;
  }

  snapshot(): VectorCanvasSvgNode {
    const children = this.#source.children.map((child) => child.snapshot());
    const hit = semanticHit(this.#source.dataset);
    const key = this.#source.dataset.id;
    const text = this.#source.text === null ? undefined : this.#source.text;
    return {
      tag: this.#source.tag,
      ...(key === undefined ? {} : { key }),
      ...(hit === undefined ? {} : { hit }),
      attrs: copyAttributes(this.#source.attrs),
      ...(text === undefined ? {} : { text }),
      ...(children.length === 0 ? {} : { children }),
    };
  }
}

class VectorFragment implements VectorSurfaceFragment {
  readonly children: VectorElement[] = [];

  appendChild(child: unknown): void {
    if (isElement(child)) this.children.push(child);
    else if (isFragment(child)) this.children.push(...child.children);
  }

  replaceChildren(...children: unknown[]): void {
    this.children.splice(0, this.children.length, ...childrenOf(children));
  }
}

class VectorRoot extends VectorElement implements VectorSurfaceRoot {
  #nodes: readonly VectorCanvasSvgNode[] = [];
  #width = 0;
  #height = 0;
  #viewBox: string | null = null;

  get nodes(): readonly VectorCanvasSvgNode[] {
    return this.#nodes;
  }

  get width(): number {
    return this.#width;
  }

  get height(): number {
    return this.#height;
  }

  get viewBox(): string | null {
    return this.#viewBox;
  }

  override setAttribute(name: string, value: string): void {
    super.setAttribute(name, value);
    if (name === "width") {
      const width = numberValue(value);
      if (width !== undefined) this.#width = width;
    } else if (name === "height") {
      const height = numberValue(value);
      if (height !== undefined) this.#height = height;
    } else if (name === "viewBox") {
      this.#viewBox = value;
    }
  }

  override replaceChildren(...children: unknown[]): void {
    super.replaceChildren(...children);
    this.#nodes = childrenOf(children).map((child) => child.snapshot());
  }
}

class VectorSurface implements VectorSurfaceBuilder {
  readonly content: VectorSurfaceRoot = new VectorRoot("g", {});
  readonly overlay: VectorSurfaceRoot = new VectorRoot("g", {});

  el(name: string, attrs: Record<string, AttributeValue>): VectorSurfaceElement {
    return new VectorElement(svgTag(name), attrs);
  }

  createFragment(): VectorSurfaceFragment {
    return new VectorFragment();
  }

  state(options: VectorSurfaceStateOptions = {}): VectorCanvasState {
    const width = options.width ?? this.content.width;
    const height = options.height ?? this.content.height;
    return {
      width,
      height,
      content: this.content.nodes,
      overlay: this.overlay.nodes,
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      ...(options.textEditor === undefined ? {} : { textEditor: options.textEditor }),
    };
  }
}

/** Build a content/overlay pair and the SvgSurface adapter used by render.ts. */
export function createVectorSurface(): VectorSurfaceBuilder {
  return new VectorSurface();
}
