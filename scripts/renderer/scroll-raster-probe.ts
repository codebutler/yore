import { required as requirePresent } from "../../sdk/std/testing/required.ts";
// Experiment only, for the fixed wheel fixture. This is NOT a production
// eligibility check: the known-hazard fallback is deliberately conservative,
// and does not prove all paint effects, cache lifetime or budget semantics.
// `verify` compares every copied/reused image with a full paint on the same GPU.
import { clientBoxRect } from "../../sdk/platform/renderer/box-geometry.ts";
import { paintExtents, type PaintCull } from "../../sdk/platform/renderer/paint-extent.ts";
import { noteWindowPicture } from "../../sdk/platform/renderer/skia-picture-debug.ts";
import { FULL_DAMAGE } from "../../sdk/platform/renderer/output-damage.ts";
import type { SkiaTree } from "../../sdk/platform/renderer/skia-renderer.ts";
import type { SkiaImage, SkiaSurface } from "../../sdk/platform/renderer/skia-api.ts";
import type { Rect, WidgetId } from "../../sdk/platform/renderer/types.ts";
import { scrollRasterRepairs } from "./scroll-raster-repair.ts";
import {
  captureScrollRasterState,
  scrollRasterHazard,
  scrollRasterChange,
  type ScrollRasterState,
} from "./scroll-raster-state.ts";

const box = (left: number, top: number, right: number, bottom: number): Rect => ({
  left,
  top,
  right,
  bottom,
  width: right - left,
  height: bottom - top,
});

/** Optional main-thread wall spans, including native waits. Verification
 * readbacks are included in rasterMs; these are not GPU execution timings. */
interface ScrollRasterTimings {
  setupMs: number;
  extentsMs: number;
  stateMs: number;
  eligibilityMs: number;
  rasterMs: number;
  finishMs: number;
  totalMs: number;
}

export function installScrollRasterProbe(
  tree: SkiaTree,
  scroller: () => WidgetId | undefined,
  mode: "full" | "copy",
  verify = false,
  policy: "strict" | "offscreen" | "sampled" = "strict",
  measure = false,
) {
  const { kit, scale } = tree.target;
  const regional = policy !== "strict";
  const sampled = policy === "sampled";
  const cache = tree.masks.cache;
  const atlasVersions = new Map<string, number>();
  const atlasChanged = () => {
    for (const [variant, version] of atlasVersions)
      if (cache.atlasVersion(variant) !== version) return true;
    return false;
  };
  // Stop restores these exact methods; wrappers forward each original receiver.
  // oxlint-disable-next-line typescript/unbound-method
  const originalPrepare = tree.prepare;
  // oxlint-disable-next-line typescript/unbound-method
  const originalBlit = tree.blit;
  // oxlint-disable-next-line typescript/unbound-method
  const originalScroll = tree.scrollTo;
  // oxlint-disable-next-line typescript/unbound-method
  const originalInvalidate = tree.invalidate;
  // oxlint-disable-next-line typescript/unbound-method
  const originalInvalidateNode = tree.invalidateNode;
  const ownMethods = new Set(
    ["prepare", "blit", "scrollTo", "invalidate", "invalidateNode"].filter((key) =>
      Object.hasOwn(tree, key),
    ),
  );
  // The experiment owns its raster. Do not keep a second, stale production
  // raster alive, or let its hit-test snapshot represent experimental frames.
  tree.releasePicture();
  let depth = 0,
    invalidations = 0,
    globalInvalidations = 0,
    previousKey = "",
    previousEligibilityKey = "",
    previousTop = 0;
  let previousState: ScrollRasterState | null = null;
  const invalidatedNodes = new Set<WidgetId>();
  let surface: SkiaSurface | null = null,
    spare: SkiaSurface | null = null,
    image: SkiaImage | null = null;
  let stopped = false;
  const stats = {
    strategy: "alternate-surfaces",
    rasterBytes: 0,
    full: 0,
    copied: 0,
    reused: 0,
    repairedCopies: 0,
    repaintRects: 0,
    repaintArea: 0,
    verified: 0,
    verifiedCopies: 0,
    verifiedReuses: 0,
    sampledVariants: 0,
    maximumDelta: 0,
    differingPixels: 0,
    failures: [] as { top: number; delta: number; pixels: number; bounds: number[] }[],
    fullReasons: {} as Record<string, number>,
    inputsChanged: {} as Record<string, number>,
    regionChecks: 0,
    ignoredChanges: 0,
    regionRejections: {} as Record<string, number>,
    hazards: {} as Record<string, number>,
    hazardDetails: [] as {
      reason: string;
      id?: WidgetId;
      kind?: string;
      rect?: Rect;
      extent?: Rect | null;
      client: Rect;
    }[],
    frames: [] as {
      at: number;
      copied: boolean;
      reused: boolean;
      top: number;
      timings?: ScrollRasterTimings;
    }[],
    overflow: false,
  };
  tree.scrollTo = function (...args) {
    depth++;
    try {
      originalScroll.apply(this, args);
      return;
    } finally {
      depth--;
    }
  };
  tree.invalidate = function () {
    if (!depth) {
      invalidations++;
      globalInvalidations++;
    }
    originalInvalidate.call(this);
  };
  tree.invalidateNode = function (id) {
    if (!depth) invalidations++;
    invalidatedNodes.add(id);
    originalInvalidateNode.call(this, id);
  };
  // The experiment's raster is made where the frame draws the window: the
  // production prepare would record a second raster, so it reports only
  // that everything may have changed.
  tree.prepare = () => FULL_DAMAGE;
  tree.blit = function (canvas) {
    const at = performance.now();
    const rect = tree.layout.get(tree.scene.rootId).rect;
    const pixelLeft = Math.floor((tree.left + rect.left - 16) * scale);
    const pixelTop = Math.floor((tree.top + rect.top - 16) * scale);
    const origin = { left: pixelLeft / scale - tree.left, top: pixelTop / scale - tree.top };
    const width = Math.ceil((tree.left + rect.right + 16) * scale) - pixelLeft;
    const height = Math.ceil((tree.top + rect.bottom + 16) * scale) - pixelTop;
    const info = {
      width,
      height,
      alphaType: kit.AlphaType.Premul,
      colorType: kit.ColorType.RGBA_8888,
      colorSpace: kit.ColorSpace.SRGB,
    };
    if (!surface || surface.width() !== width || surface.height() !== height) {
      image?.delete();
      image = null;
      surface?.dispose();
      spare?.dispose();
      surface = canvas.makeSurface(info);
      spare = canvas.makeSurface(info);
      if (!surface || !spare) {
        surface?.dispose();
        spare?.dispose();
        surface = spare = null;
        throw new Error("Scroll probe surface allocation failed");
      }
      stats.rasterBytes = width * height * 8;
    }
    const id = scroller();
    const item = id === undefined || !tree.layout.has(id) ? null : tree.layout.get(id);
    const client = item ? clientBoxRect(item.rect, item.paint, item.scrollbarGutter) : null;
    const offset = id === undefined ? null : tree.scrollOffsets.get(id);
    const top = offset?.top ?? 0,
      dy = (top - previousTop) * scale;
    const pixels = client
      ? [
          (client.left - origin.left) * scale,
          (client.top - origin.top) * scale,
          (client.right - origin.left) * scale,
          (client.bottom - origin.top) * scale,
        ]
      : null;
    const inputs = [
      tree.scene.revision,
      invalidations,
      id,
      client,
      origin,
      width,
      height,
      tree.masks.revision,
      tree.masks.cache.atlasRevision,
      tree.images.revision,
      tree.target.text.fontRevision,
      tree.hover,
      tree.hoverLink,
      tree.scrollbarHover,
      tree.focus,
      tree.focusVisible,
      tree.active,
      tree.target.palette,
      tree.target.colorScheme,
      tree.target.reducedMotion,
      offset?.left ?? 0,
    ];
    const key = JSON.stringify(inputs);
    const eligibility = [...inputs];
    if (regional) {
      eligibility[0] = 0; // The region comparison checks scene changes.
      eligibility[1] = globalInvalidations;
      eligibility[7] = 0; // Mask identity and node invalidations are checked below.
    }
    if (sampled) eligibility[8] = 0; // Check the raster's sampled variants instead.
    const eligibilityKey = JSON.stringify(eligibility);
    if (previousKey && key !== previousKey) {
      const before: unknown = JSON.parse(previousKey),
        after: unknown = JSON.parse(key);
      if (!Array.isArray(before) || !Array.isArray(after))
        throw new Error("Invalid internal scroll probe signature");
      const names = [
        "scene",
        "invalidations",
        "scroller",
        "client",
        "origin",
        "width",
        "height",
        "masks",
        "atlas",
        "images",
        "fonts",
        "hover",
        "hoverLink",
        "scrollbarHover",
        "focus",
        "focusVisible",
        "active",
        "palette",
        "scheme",
        "reducedMotion",
        "horizontal",
      ];
      for (let i = 0; i < names.length; i++) {
        const name = requirePresent(names[i], "expected input name");
        const previous: unknown = before[i];
        const current: unknown = after[i];
        if (JSON.stringify(previous) !== JSON.stringify(current))
          stats.inputsChanged[name] = (stats.inputsChanged[name] ?? 0) + 1;
      }
    }
    const setupEnd = measure ? performance.now() : 0;
    const extents = paintExtents(tree.scene, tree.layout);
    const extentsEnd = measure ? performance.now() : 0;
    const state =
      regional && id !== undefined ? captureScrollRasterState(tree, id, top, extents) : null;
    const stateEnd = measure ? performance.now() : 0;
    const stationary: Rect[] = [];
    const hazard =
      id !== undefined && client ? scrollRasterHazard(tree, id, client, extents, stationary) : null;
    const repairs = client
      ? scrollRasterRepairs(client, stationary, dy / scale, scale, origin)
      : null;
    if (hazard) {
      const key = hazard.reason + (hazard.id === undefined ? "" : ` #${String(hazard.id)}`);
      if (!stats.hazards[key] && stats.hazardDetails.length < 32)
        stats.hazardDetails.push({
          ...hazard,
          ...(hazard.id === undefined
            ? {}
            : {
                kind: tree.scene.get(hazard.id).kind,
                rect: { ...tree.layout.get(hazard.id).rect },
                extent: extents.get(hazard.id),
              }),
          client: { ...requirePresent(client, "client") },
        });
      stats.hazards[key] = (stats.hazards[key] ?? 0) + 1;
    }
    let reason = !image
      ? "initial"
      : hazard
        ? hazard.reason
        : eligibilityKey !== previousEligibilityKey
          ? "inputs"
          : sampled && atlasChanged()
            ? "atlas dependency"
            : tree.motionActive || tree.painter.animating
              ? "animation"
              : !pixels || !pixels.every(Number.isInteger) || !Number.isInteger(dy)
                ? "fractional"
                : (!dy && !sampled) || Math.abs(dy) >= pixels[3] - pixels[1]
                  ? "distance"
                  : repairs === null
                    ? "repair budget"
                    : null;
    if (!reason && regional) {
      const overlap = box(
        requirePresent(client, "client").left,
        requirePresent(client, "client").top + Math.max(0, -dy / scale) + top,
        requirePresent(client, "client").right,
        requirePresent(client, "client").bottom - Math.max(0, dy / scale) + top,
      );
      const result = scrollRasterChange(previousState, state, overlap, invalidatedNodes);
      stats.regionChecks++;
      stats.ignoredChanges += result.ignored;
      if (result.reason) {
        const key = result.reason + (result.id === undefined ? "" : ` #${String(result.id)}`);
        stats.regionRejections[key] = (stats.regionRejections[key] ?? 0) + 1;
        reason = "region";
      }
    }
    if (mode === "full") reason = "control";
    const reuse = !reason && dy === 0;
    const eligibilityEnd = measure ? performance.now() : 0;
    const target = surface.getCanvas();
    const draw = (destination: typeof target, damage?: Rect) => {
      destination.save();
      try {
        destination.scale(scale, scale);
        destination.translate(-origin.left, -origin.top);
        let cull: PaintCull | undefined;
        if (damage) {
          destination.clipRect(
            kit.LTRBRect(damage.left, damage.top, damage.right, damage.bottom),
            kit.ClipOp.Intersect,
            false,
          );
          cull = { rect: damage, extent: (id) => extents.get(id) };
        }
        destination.clear(kit.TRANSPARENT);
        tree.painter.paint(
          destination,
          tree.scene,
          tree.layout,
          tree.pendingSliderProjections,
          tree.progressStarts,
          cull,
          true,
          damage ? false : { kind: "node", get: (id) => extents.get(id) },
        );
      } finally {
        destination.restore();
      }
    };
    cache.withoutAtlasChanges(() => {
      const drawnVariants = new Map<string, number>();
      const paintImage = () => {
        if (reuse) {
          stats.reused++;
        } else if (reason) {
          stats.full++;
          stats.fullReasons[reason] = (stats.fullReasons[reason] ?? 0) + 1;
          image?.delete();
          image = null;
          draw(target);
        } else {
          const [left, upper, right, lower] = requirePresent(pixels, "pixels");
          const destTop = requirePresent(upper, "expected pixel top") + Math.max(0, -dy),
            destBottom = lower - Math.max(0, dy);
          // Read from the previous surface, never from this destination's own
          // snapshot. Clearing permits the ordinary SrcOver image program even
          // when the copied pixels have alpha. Preserve stationary chrome too.
          target.clear(kit.TRANSPARENT);
          target.drawImage(requirePresent(image, "image"), 0, 0);
          target.save();
          try {
            target.clipRect([left, destTop, right, destBottom], kit.ClipOp.Intersect, false);
            target.clear(kit.TRANSPARENT);
            target.drawImage(requirePresent(image, "image"), 0, -dy);
          } finally {
            target.restore();
          }
          requirePresent(image, "image").delete();
          image = null;
          for (const repair of requirePresent(repairs, "repairs")) draw(target, repair);
          // The scrollbar belongs to the viewport and must not move with content.
          draw(
            target,
            box(
              requirePresent(client, "client").right,
              requirePresent(item, "item").rect.top,
              requirePresent(item, "item").rect.right + 2,
              requirePresent(item, "item").rect.bottom + 2,
            ),
          );
          stats.copied++;
          if (stationary.length) stats.repairedCopies++;
          stats.repaintRects += requirePresent(repairs, "repairs").length;
          stats.repaintArea += requirePresent(repairs, "repairs").reduce(
            (sum, r) => sum + r.width * r.height,
            0,
          );
        }
        // A draw can evict or replace a sampled atlas entry. As in production's
        // damage path, never retain pixels from two generations in one image.
        if (sampled && !reason && atlasChanged()) {
          if (reuse) stats.reused--;
          else {
            stats.copied--;
            if (stationary.length) stats.repairedCopies--;
          }
          reason = "atlas changed during paint";
          stats.full++;
          stats.fullReasons[reason] = (stats.fullReasons[reason] ?? 0) + 1;
          image?.delete();
          image = null;
          drawnVariants.clear();
          draw(target);
        }
      };
      if (sampled) cache.collectAtlasVariants(drawnVariants, paintImage);
      else paintImage();
      if (reason) atlasVersions.clear();
      for (const [variant, version] of drawnVariants) atlasVersions.set(variant, version);
      stats.sampledVariants = atlasVersions.size;
      if (!reuse || reason) image = requirePresent(surface, "surface").makeImageSnapshot();
      if (!image) throw new Error("Scroll probe snapshot failed");
      if (!reason && verify) {
        const reference = canvas.makeSurface(info);
        if (!reference) throw new Error("Scroll probe reference allocation failed");
        try {
          draw(reference.getCanvas());
          if (!image.readPixels)
            throw new Error("Scroll probe snapshot does not support pixel readback");
          const a = image.readPixels(0, 0, info);
          const b = reference.getCanvas().readPixels(0, 0, info);
          if (!a || !b || a.length !== width * height * 4 || b.length !== a.length)
            throw new Error("Scroll probe readback failed");
          let delta = 0,
            changed = 0,
            left = width,
            upper = height,
            right = 0,
            lower = 0;
          for (let i = 0; i < a.length; i += 4) {
            let value = 0;
            for (let c = 0; c < 4; c++) value = Math.max(value, Math.abs(a[i + c] - b[i + c]));
            if (!value) continue;
            changed++;
            delta = Math.max(delta, value);
            const x = (i / 4) % width,
              y = Math.floor(i / 4 / width);
            left = Math.min(left, x);
            upper = Math.min(upper, y);
            right = Math.max(right, x + 1);
            lower = Math.max(lower, y + 1);
          }
          stats.verified++;
          if (reuse) stats.verifiedReuses++;
          else stats.verifiedCopies++;
          stats.maximumDelta = Math.max(stats.maximumDelta, delta);
          stats.differingPixels += changed;
          if (delta && stats.failures.length < 32)
            stats.failures.push({
              top,
              delta,
              pixels: changed,
              bounds: [left, upper, right, lower],
            });
        } finally {
          reference.dispose();
        }
      }
    });
    const rasterEnd = measure ? performance.now() : 0;
    if (!reuse || reason) [surface, spare] = [requirePresent(spare, "spare"), surface];
    previousKey = key;
    previousEligibilityKey = eligibilityKey;
    previousState = state;
    invalidatedNodes.clear();
    previousTop = top;
    noteWindowPicture(tree.scene.rootId, reason ? "recorded" : reuse ? "reused" : "damaged");
    const opacity = tree.layout.get(tree.scene.rootId).paint.opacity ?? 1;
    const composite = opacity === 1 ? null : new kit.Paint();
    canvas.save();
    try {
      composite?.setAlphaf(opacity);
      canvas.translate(origin.left, origin.top);
      canvas.scale(1 / scale, 1 / scale);
      canvas.drawImage(requirePresent(image, "image"), 0, 0, composite);
    } finally {
      composite?.delete();
      canvas.restore();
    }
    const finish = measure ? performance.now() : 0;
    if (stats.frames.length < 5000)
      stats.frames.push({
        at,
        copied: !reason && !reuse,
        reused: !reason && reuse,
        top,
        ...(measure
          ? {
              timings: {
                setupMs: setupEnd - at,
                extentsMs: extentsEnd - setupEnd,
                stateMs: stateEnd - extentsEnd,
                eligibilityMs: eligibilityEnd - stateEnd,
                rasterMs: rasterEnd - eligibilityEnd,
                finishMs: finish - rasterEnd,
                totalMs: finish - at,
              },
            }
          : {}),
      });
    else stats.overflow = true;
  };
  return {
    stats,
    verifyNextPaint() {
      if (stopped || !tree.target.invalidate)
        throw new Error("Scroll probe cannot request verification");
      const before = stats.verified;
      verify = true;
      // Request a frame without declaring the cached pixels invalid. Otherwise
      // this would verify a replacement full paint instead of the scored image.
      tree.target.invalidate();
      return before;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      tree.prepare = originalPrepare;
      tree.blit = originalBlit;
      tree.scrollTo = originalScroll;
      tree.invalidate = originalInvalidate;
      tree.invalidateNode = originalInvalidateNode;
      for (const key of ["prepare", "blit", "scrollTo", "invalidate", "invalidateNode"])
        if (!ownMethods.has(key)) Reflect.deleteProperty(tree, key);
      image?.delete();
      surface?.dispose();
      spare?.dispose();
      tree.invalidate();
    },
  };
}
