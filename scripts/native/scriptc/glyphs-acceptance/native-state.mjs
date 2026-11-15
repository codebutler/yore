import { z } from "zod";

const rectSchema = z.looseObject({
  left: z.number(),
  top: z.number(),
  width: z.number(),
  height: z.number(),
  right: z.number(),
  bottom: z.number(),
});
const viewportSchema = z.looseObject({
  left: z.number(),
  top: z.number(),
  width: z.number(),
  height: z.number(),
});
const assetSchema = z.looseObject({ ready: z.boolean(), source: z.string(), kind: z.string() });
const waitSchema = z.looseObject({
  readyAtPresentedFrames: z.number(),
  afterPresentedFrames: z.number(),
  requiredAssets: z.number(),
});
const nodeSchema = z.looseObject({
  id: z.number(),
  kind: z.string(),
  children: z.array(z.number()),
  rect: rectSchema,
  state: z.looseObject({
    content: z.looseObject({ text: z.string().optional(), imageSource: z.string().optional() }),
    semantics: z.looseObject({
      role: z.string().optional(),
      label: z.string().optional(),
      selected: z.boolean().optional(),
    }),
    paint: z.looseObject({ recipe: z.string().optional(), maskImage: z.string().optional() }),
    interactions: z.looseObject({ scroll: z.boolean().optional(), resize: z.boolean().optional() }),
    control: z.looseObject({ value: z.string().optional(), placeholder: z.string().optional() }),
  }),
  asset: assetSchema.optional(),
  scrollOffset: z.looseObject({ left: z.number(), top: z.number() }).optional(),
  scrollViewport: viewportSchema.optional(),
});
const snapshotSchema = z.looseObject({
  schema: z.literal(1),
  runtime: z.enum(["bun-native-reference", "scriptc"]),
  app: z.string(),
  inputSource: z.string(),
  geometry: z.unknown(),
  presentedFrames: z.number(),
  lifecycleCommands: z.array(z.string()).optional(),
  assetWaits: z.array(waitSchema).optional(),
  roots: z.array(z.looseObject({ visible: z.boolean(), nodes: z.array(nodeSchema) })),
});
/** @typedef {z.infer<typeof nodeSchema>} SnapshotNode */
/** @typedef {z.infer<typeof rectSchema>} SnapshotRect */
/** @typedef {ReturnType<typeof nativeState>} NativeState */

// Independent observations over the host's generic retained-tree snapshots.
// This module neither creates widgets nor changes application/renderer state.
/** @param {unknown} input */
export function nativeState(input) {
  const snapshot = snapshotSchema.parse(input);
  const roots = snapshot.roots;
  const nodes = roots.flatMap((root) => root.nodes);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  /** @param {SnapshotNode | undefined} node @returns {SnapshotNode[]} */
  function subtree(node) {
    return node ? [node, ...node.children.flatMap((id) => subtree(byId.get(id)))] : [];
  }
  /** @param {SnapshotNode | undefined} node */
  const text = (node) =>
    subtree(node)
      .map((child) => child.state.content.text ?? "")
      .join("");
  const frame = nodes.find((node) => node.kind === "application-window");
  const navigation = nodes.find((node) => node.state.semantics.role === "navigation");
  const status = nodes.find((node) => node.state.paint.recipe === "status-bar");
  const statusParts = subtree(status)
    .filter((node) => typeof node.state.content.text === "string")
    .map((node) => ({ text: node.state.content.text, rect: node.rect }));
  const sidebar = subtree(navigation)
    .filter((node) => node.state.semantics.role === "button")
    .map((node) => {
      const parts = node.children.map((id) => text(byId.get(id)));
      return {
        label: parts[0],
        count: Number(parts[1]),
        selected: node.state.semantics.selected === true,
        rect: node.rect,
      };
    });
  const tiles = nodes
    .filter(
      (node) =>
        node.state.semantics.selected !== undefined && node.state.semantics.role !== "button",
    )
    .map((node) => {
      const asset = subtree(node).find(
        (child) => child.state.paint.maskImage || child.state.content.imageSource,
      );
      return {
        label: node.state.semantics.label,
        selected: node.state.semantics.selected === true,
        path: asset?.state.paint.maskImage ?? asset?.state.content.imageSource ?? "",
        asset: asset?.asset ?? null,
        rect: node.rect,
      };
    });
  const grid = nodes.find(
    (node) => node.state.interactions.scroll && node.state.interactions.resize,
  );
  const field = nodes.find((node) => node.kind === "text-field");
  return {
    runtime: snapshot.runtime,
    app: snapshot.app,
    inputSource: snapshot.inputSource,
    lifecycleCommands: snapshot.lifecycleCommands ?? [],
    geometry: snapshot.geometry,
    presentedFrames: snapshot.presentedFrames,
    assetWaits: snapshot.assetWaits ?? [],
    mounted: !!frame,
    visible: roots.some((root) => root.visible),
    frame: frame?.rect,
    field: field
      ? {
          rect: field.rect,
          value: field.state.control.value,
          placeholder: field.state.control.placeholder,
        }
      : null,
    button: nodes.find((node) => node.kind === "button" && text(node) === "Apply")?.rect,
    close: nodes.find((node) => node.kind === "window-close")?.rect,
    texts: nodes
      .filter((node) => typeof node.state.content.text === "string")
      .map((node) => node.state.content.text),
    status: text(status),
    statusRect: status?.rect,
    statusParts,
    sidebar,
    tiles,
    grid: grid
      ? {
          ...grid.rect,
          scrollTop: grid.scrollOffset?.top ?? null,
          viewport: grid.scrollViewport
            ? {
                left: grid.scrollViewport.left,
                top: grid.scrollViewport.top,
                right: grid.scrollViewport.left + grid.scrollViewport.width,
                bottom: grid.scrollViewport.top + grid.scrollViewport.height,
              }
            : null,
        }
      : null,
  };
}

/** @param {{ visible: boolean, presentedFrames: number, assetWaits?: z.infer<typeof waitSchema>[], grid?: { viewport: {left:number,top:number,right:number,bottom:number} | null } | null, tiles: {path?:string,rect:SnapshotRect,asset?:{ready:boolean} | null}[] } | null | undefined} state */
export function assertVisibleAssets(state) {
  const viewport = state?.grid?.viewport;
  if (!state?.visible || !viewport) throw new Error("Visible asset viewport is missing");
  if (!Number.isSafeInteger(state.presentedFrames) || state.presentedFrames < 1)
    throw new Error("No successful native presentation was observed");
  const receipt = state.assetWaits?.at(-1);
  if (
    !receipt ||
    !Number.isSafeInteger(receipt.requiredAssets) ||
    receipt.requiredAssets < 1 ||
    !Number.isSafeInteger(receipt.readyAtPresentedFrames) ||
    !Number.isSafeInteger(receipt.afterPresentedFrames) ||
    receipt.afterPresentedFrames <= receipt.readyAtPresentedFrames ||
    state.presentedFrames < receipt.afterPresentedFrames
  )
    throw new Error("No successful native presentation after asset readiness was observed");
  const visible = state.tiles.filter(
    ({ rect }) =>
      rect.right > viewport.left &&
      rect.left < viewport.right &&
      rect.bottom > viewport.top &&
      rect.top < viewport.bottom,
  );
  if (!visible.length) throw new Error("Required visible assets are empty");
  for (const tile of visible)
    if (tile.asset?.ready !== true)
      throw new Error(
        `Visible asset has no confirmed decoded/backed resource: ${String(tile.path)}`,
      );
}

/** @param {{ visible:boolean, frame?:SnapshotRect, grid?:{viewport:{left:number,top:number,right:number,bottom:number} | null} | null, tiles:{path?:string,selected:boolean,rect:SnapshotRect}[] } | null | undefined} state @param {string} path */
export function assertRevealedTile(state, path) {
  const tile = state?.tiles.find((tile) => tile.selected && tile.path === path);
  const viewport = state?.grid?.viewport;
  const frame = state?.frame;
  if (!state?.visible || !tile || !viewport || !frame)
    throw new Error(`Selected tile/visible clipping viewport missing: ${path}`);
  const left = Math.max(viewport.left, frame.left);
  const top = Math.max(viewport.top, frame.top);
  const right = Math.min(viewport.right, frame.right);
  const bottom = Math.min(viewport.bottom, frame.bottom);
  const r = tile.rect;
  if (
    ![left, top, right, bottom, r.left, r.top, r.right, r.bottom].every(Number.isFinite) ||
    r.width <= 0 ||
    r.height <= 0 ||
    r.left < left ||
    r.top < top ||
    r.right > right ||
    r.bottom > bottom
  )
    throw new Error(`Selected tile is clipped/offscreen: ${path}`);
}

/** @param {{statusRect?:SnapshotRect,statusParts:{text?:string,rect:SnapshotRect}[]} | null | undefined} state */
export function assertPaintedStatus(state) {
  const rect = state?.statusRect;
  if (!rect || state.statusParts.length === 0) throw new Error("Glyphs status is absent");
  for (const part of state.statusParts) {
    const r = part.rect;
    if (![r.left, r.top, r.width, r.height, r.right, r.bottom].every(Number.isFinite))
      throw new Error("Status text has invalid geometry");
    if (
      r.width <= 0 ||
      r.height <= 0 ||
      r.left < rect.left - 1 ||
      r.top < rect.top - 1 ||
      r.right > rect.right + 1 ||
      r.bottom > rect.bottom + 1
    )
      throw new Error(`Status text is clipped: ${JSON.stringify(part)}`);
  }
  // Inline fallback glyphs can be taller than the UI face. A real single
  // line shares vertical space and advances horizontally; equal tops are
  // not required (the native emoji face has a taller ascent).
  const lineTop = Math.max(...state.statusParts.map((part) => part.rect.top));
  const lineBottom = Math.min(...state.statusParts.map((part) => part.rect.bottom));
  if (lineTop >= lineBottom) throw new Error("Status text incorrectly stacks on multiple lines");
  let previous;
  for (const part of state.statusParts) {
    if (previous && part.rect.left < previous.rect.right - 1)
      throw new Error("Status text does not advance on a single line");
    previous = part;
  }
}

/** @param {NativeState} state @param {{ total:number, sets:unknown[], pairs:{path:string}[] }} assets */
export function assertInitialGlyphs(state, assets) {
  if (!state.visible || !state.mounted || !state.tiles.length)
    throw new Error("Glyphs grid is empty/hidden");
  if (!state.status.includes(`${String(assets.total)} icons`))
    throw new Error("Glyphs corpus count is missing");
  if (state.sidebar.length !== assets.sets.length + 1)
    throw new Error("Glyphs categories are missing");
  if (!state.tiles.every((tile) => assets.pairs.some((pair) => pair.path === tile.path)))
    throw new Error("Glyphs grid references an unexpected/missing corpus asset");
  assertPaintedStatus(state);
  assertVisibleAssets(state);
}

const dimensionsSchema = z.looseObject({
  geometry: z.looseObject({ width: z.number(), height: z.number() }),
});
/** @param {unknown} value */
export function snapshotDimensions(value) {
  return dimensionsSchema.parse(value).geometry;
}
