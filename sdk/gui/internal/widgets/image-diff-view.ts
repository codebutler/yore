// ImageDiffView — reviewing a picture against the one it should match (a
// failed picture snapshot, a version's image): the two side by side with
// their difference, the changed pixels tinted over the old picture, an
// onion skin, a swipe, and a pixel zoom with a readout of both pictures'
// pixel under the pointer. Prev / Next change step through the changed
// areas; Accept and Reject are requests the program answers.
//
// Every picture is a canvas of the picture's own size whose pixels are
// written straight (`CanvasDrawing.writePixels`): the blended modes are
// composed into one RGBA buffer by the pure model (image-diff-model.ts), and
// Zoom scales the canvas's laid-out size with sharp pixels, its backing
// unchanged. So every mode draws the same on every renderer.

import { observeActionFailure } from "../action-completion.ts";
import { itemAt } from "../../../std/array.ts";
import { computed, effect, signal, untrack, type ReadSignal } from "../../../std/signal.ts";
import { Color } from "../../../std/color.ts";
import type { CanvasPixels } from "../../../platform/renderer/canvas-values-contract.ts";
import { mountedEnvironmentOf, type UiEnvironment } from "../../environment.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { canvasDrawing } from "../canvas-drawing.ts";
import {
  ZOOM_STEPS,
  changedRegions,
  composeDifference,
  composeOnion,
  composeSwipe,
  imageModes,
  imagePixels,
  outlineRegion,
  pixelAt,
  sizeMismatch,
  type DiffImage,
  type ImageDiffMode,
  type ImageDiffValue,
  type Region,
} from "../image-diff-model.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Canvas, canvasModes } from "./canvas.ts";
import { resolveColorHex } from "./color-picker-panel.ts";
import { Segmented } from "./segmented.ts";
import { Select } from "./select.ts";
import { Slider } from "./slider.ts";
import { Spacer } from "./spacer.ts";
import { Text } from "./text.ts";
import { Widget, foregroundColor } from "./widget.ts";
import { Listeners } from "../listeners.ts";

const MODE_LABELS: Record<ImageDiffMode, string> = {
  side: "Side by side",
  difference: "Difference",
  onion: "Onion skin",
  swipe: "Swipe",
  zoom: "Zoom",
};

/** The modes with a control of their own (opacity, divider, zoom). */
const HAS_CONTROLS: ReadonlySet<ImageDiffMode> = new Set(["onion", "swipe", "zoom"]);
/** The zoom a review opens at. */
const DEFAULT_ZOOM = 4;
/** The tint for changed pixels before the view has an environment to
 *  resolve the accent in (a test's renderer). */
const FALLBACK_TINT: readonly [number, number, number] = [255, 0, 0];

/** One canvas on the stage and how to fill it. */
interface Picture {
  readonly canvas: Canvas;
  readonly pixels: () => CanvasPixels;
}

/** Reviews a picture against the one it should match: side by side, the
 *  difference, an onion skin, a swipe, and a pixel zoom. */
export class ImageDiffView extends Widget {
  readonly #value = signal<ImageDiffValue | null>(null);
  readonly #mode = signal<ImageDiffMode>("side");
  readonly #opacity = signal(50);
  readonly #swipe = signal(50);
  readonly #zoom = signal(DEFAULT_ZOOM);
  readonly #region = signal(-1);
  readonly #acceptLabel = signal("Accept");
  readonly #readout = signal("");
  readonly #accept = new Listeners<() => unknown>();
  readonly #reject = new Listeners<() => unknown>();
  readonly #offered = computed(() => {
    const value = this.#value.get();
    return value ? imageModes(value) : [];
  });
  readonly #shown = computed<ImageDiffMode>(() => {
    const mode = this.#mode.get();
    return this.#offered.get().includes(mode) ? mode : "side";
  });
  readonly #regions = computed<readonly Region[]>(() => {
    const value = this.#value.get();
    if (!value?.diff) return [];
    return value.regions ?? changedRegions(value.diff);
  });
  #pictures: Picture[] = [];
  #paintQueued = false;
  #cancelPaint: (() => void) | null = null;
  /** The environment whose accent and light/dark the pictures follow. */
  #themeEnvironment: UiEnvironment | null = null;
  #unwatchTheme: (() => void) | null = null;
  /** The stage's laid-out size (its last resize), for centring a change. */
  #stageSize = { width: 0, height: 0 };
  readonly #stage: Box;

  /** Makes an empty review; give it a value. */
  constructor() {
    super("box");
    this.flexCol().gap(6).minW(0).minH(0);

    // ── Header ────────────────────────────────────────────────────────────
    const count = new Text("").style("bold").bindText(
      computed(() => {
        const value = this.#value.get();
        if (!value) return "";
        if (!value.expected) return "New snapshot";
        const n = value.differing;
        return `${String(n)} ${n === 1 ? "pixel differs" : "pixels differ"}`;
      }),
    );
    const mismatchText = computed(() => {
      const value = this.#value.get();
      return value ? (sizeMismatch(value) ?? "") : "";
    });
    const mismatch = new Text("")
      .foreground(foregroundColor(0.7))
      .bindText(mismatchText)
      .bindVisible(computed(() => mismatchText.get() !== ""));
    const modes = new Box().flexRow();
    this.own(
      effect(() => {
        // Only a change in what is offered rebuilds the picker (the lists
        // are shared constants).
        const offered = this.#offered.get();
        untrack(() => {
          const picker = new Segmented<ImageDiffMode>(
            offered.map((value) => ({ value, label: MODE_LABELS[value] })),
          )
            .bindValue(this.#shown)
            .onChange((mode) => {
              this.#pick(mode);
            });
          this.#replace(modes, [picker]);
        });
      }),
    );
    const hasRegions = computed(() => this.#regions.get().length > 0);
    const step = (icon: string, label: string, by: number) =>
      new Button()
        .look("tool")
        .icon(icon)
        .tooltip(label)
        .ariaLabel(label)
        .bindEnabled(hasRegions)
        .onClick(() => {
          this.#step(by);
        });
    const accept = new Button("").bindText(this.#acceptLabel).onClick(() => {
      this.#request(this.#accept.values());
    });
    const reject = new Button("Reject").onClick(() => {
      this.#request(this.#reject.values());
    });
    const header = new Box()
      .flexRow()
      .gap(8)
      .wrap()
      .children([
        count,
        mismatch,
        modes,
        new Spacer(),
        step("arrow-up", "Previous Change", -1),
        step("arrow-down", "Next Change", 1),
        accept,
        reject,
      ]);

    // ── The mode's own control: opacity, divider or zoom ──────────────────
    const controls = new Box().flexRow().gap(8);
    this.own(
      effect(() => {
        const mode = this.#shown.get();
        untrack(() => {
          this.#replace(controls, this.#controlsFor(mode));
        });
      }),
    );
    controls.bindVisible(
      computed(() => HAS_CONTROLS.has(this.#shown.get()) && !!this.#value.get()),
    );

    // ── The stage ─────────────────────────────────────────────────────────
    this.#stage = new Box().flexRow().gap(12).items("start").scroll().minH(0).minW(0).grow();
    this.own(
      effect(() => {
        const value = this.#value.get();
        const mode = this.#shown.get();
        const zoom = this.#zoom.get();
        untrack(() => {
          this.#build(value, mode, zoom);
        });
      }),
    );
    // The blended pictures follow their slider, and every picture outlines
    // the change Previous / Next Change selected.
    this.own(
      effect(() => {
        this.#opacity.get();
        this.#swipe.get();
        this.#region.get();
        untrack(() => {
          this.#schedulePaint();
        });
      }),
    );
    this.#stage.onResize(({ id, width, height }) => {
      if (id === this.#stage.id) this.#stageSize = { width, height };
    });
    this.own(() => {
      this.#cancelPaint?.();
      this.#unwatchTheme?.();
    });

    const footer = new Text("")
      .style("code")
      .foreground(foregroundColor(0.75))
      .bindText(this.#readout)
      .bindVisible(computed(() => this.#shown.get() === "zoom"));

    this.children([header, controls, this.#stage, footer]);
  }

  /** The pictures to review, or null for none. */
  value(value: ImageDiffValue | null): this {
    this.#region.set(-1);
    this.#readout.set("");
    this.#value.set(value);
    return this;
  }

  /** The pictures under review, or null for none. */
  getValue(): ImageDiffValue | null {
    return untrack(() => this.#value.get());
  }

  /** Follows a signal of the pictures to review. */
  bindValue(value: ReadSignal<ImageDiffValue | null>): this {
    this.own(effect(() => this.value(value.get())));
    return this;
  }

  /** Shows the pictures this way (a mode the value does not offer shows
   *  them side by side). */
  mode(mode: ImageDiffMode): this {
    this.#mode.set(mode);
    return this;
  }

  /** How the pictures show now. */
  getMode(): ImageDiffMode {
    return untrack(() => this.#shown.get());
  }

  /** The modes the current value offers: all five when the pictures line
   *  up; Side by side and Zoom for a new picture or a change of size. */
  getModes(): readonly ImageDiffMode[] {
    return untrack(() => this.#offered.get());
  }

  /** The changed area Previous / Next Change last selected, or null. */
  selectedRegion(): Region | null {
    return untrack(() => itemAt(this.#regions.get(), this.#region.get()) ?? null);
  }

  /** What the pointer's pixel reads in Zoom ("12, 4 — expected … — actual …"). */
  getReadout(): string {
    return untrack(() => this.#readout.get());
  }

  /** The Accept button's text ("Accept", or "Keep" for a new picture). */
  acceptLabel(text: string): this {
    this.#acceptLabel.set(text);
    return this;
  }

  /** The Accept button's text. */
  getAcceptLabel(): string {
    return untrack(() => this.#acceptLabel.get());
  }

  /** Accept was pressed: keep the actual picture. */
  onAccept(fn: () => unknown): this {
    this.#accept.add(fn);
    return this;
  }

  /** Reject was pressed: throw the actual picture away. */
  onReject(fn: () => unknown): this {
    this.#reject.add(fn);
    return this;
  }

  #request(handlers: readonly (() => unknown)[]): void {
    // One request keeps its original owner even if a callback disposes the view.
    const environment = mountedEnvironmentOf(this);
    handlers.forEach((fn) => {
      const completion = fn();
      if (completion instanceof Promise) {
        const pending: Promise<unknown> = completion;
        if (environment) environment.retirement.own(pending);
        else observeActionFailure(pending, "[image-diff] action rejected:");
      }
    });
  }

  #pick(mode: ImageDiffMode): void {
    this.#readout.set("");
    this.#mode.set(mode);
  }

  /** Swaps a box's children, disposing the ones it drops. */
  #replace(box: Box, next: readonly WidgetNode[]): void {
    const old = box.childNodes.slice();
    box.replaceChildren(next);
    for (const child of old) if (!next.includes(child)) child.dispose();
  }

  #controlsFor(mode: ImageDiffMode): (Text | Slider | Select)[] {
    if (mode === "onion")
      return [
        new Text("Opacity").style("inline"),
        new Slider(
          untrack(() => this.#opacity.get()),
          0,
          100,
        )
          .w(160)
          .ariaLabel("Opacity")
          .onInput((v) => {
            this.#opacity.set(v);
          }),
      ];
    if (mode === "swipe")
      return [
        new Text("Divider").style("inline"),
        new Slider(
          untrack(() => this.#swipe.get()),
          0,
          100,
        )
          .w(160)
          .ariaLabel("Divider")
          .onInput((v) => {
            this.#swipe.set(v);
          }),
      ];
    if (mode === "zoom")
      return [
        new Text("Zoom").style("inline"),
        new Select(ZOOM_STEPS.map((n) => ({ value: String(n), label: `${String(n)}×` })))
          .value(String(untrack(() => this.#zoom.get())))
          .ariaLabel("Zoom")
          .onChange((v) => {
            this.#zoom.set(Number(v));
          }),
      ];
    return [];
  }

  /** A canvas showing a `width`×`height` picture at `scale`, sharp. */
  #canvas(image: DiffImage, scale: number, pixels: () => CanvasPixels): Canvas {
    const canvas = new Canvas()
      .backing(image.width, image.height)
      .pixelated()
      .w(image.width * scale)
      .h(image.height * scale)
      .flexNone();
    canvasDrawing(canvas);
    this.#pictures.push({ canvas, pixels });
    return canvas;
  }

  #captioned(caption: string, canvas: Canvas): Box {
    return new Box()
      .flexCol()
      .gap(4)
      .flexNone()
      .children([new Text(caption).style("caption"), canvas]);
  }

  #build(value: ImageDiffValue | null, mode: ImageDiffMode, zoom: number): void {
    this.#pictures = [];
    const next: Box[] = [];
    if (value) {
      const { expected, actual, diff } = value;
      const tinted = (e: DiffImage, d: DiffImage) => () => composeDifference(e, d, this.#tint());
      const blended = (compose: () => CanvasPixels) => [
        this.#captioned(MODE_LABELS[mode], this.#canvas(actual, 1, compose)),
      ];
      if (mode === "side") {
        if (expected)
          next.push(
            this.#captioned(
              "Expected",
              this.#canvas(expected, 1, () => imagePixels(expected)),
            ),
          );
        next.push(
          this.#captioned(
            expected ? "Actual" : "New snapshot",
            this.#canvas(actual, 1, () => imagePixels(actual)),
          ),
        );
        if (expected && diff)
          next.push(
            this.#captioned("Difference", this.#canvas(expected, 1, tinted(expected, diff))),
          );
      } else if (mode === "difference" && expected && diff) {
        next.push(...blended(tinted(expected, diff)));
      } else if (mode === "onion" && expected) {
        next.push(...blended(() => composeOnion(expected, actual, this.#opacity.get() / 100)));
      } else if (mode === "swipe" && expected) {
        next.push(
          ...blended(() => composeSwipe(expected, actual, this.#swipe.get() / 100, this.#tint())),
        );
      } else if (mode === "zoom") {
        const zoomed = (caption: string, image: DiffImage) => {
          const canvas = this.#canvas(image, zoom, () => imagePixels(image));
          canvas.onPointer((e) => {
            if (e.phase === "leave") {
              this.#readout.set("");
              return;
            }
            if (e.phase !== "move" && e.phase !== "down" && e.phase !== "enter") return;
            const x = Math.floor(((e.clientX - e.bounds.left) / e.bounds.width) * image.width);
            const y = Math.floor(((e.clientY - e.bounds.top) / e.bounds.height) * image.height);
            this.#readout.set(readout(value, x, y));
          });
          return this.#captioned(caption, canvas);
        };
        if (expected) next.push(zoomed("Expected", expected));
        next.push(zoomed(expected ? "Actual" : "New snapshot", actual));
      }
    }
    this.#replace(this.#stage, next);
    this.#schedulePaint();
  }

  /** Writes every picture once the stage is on screen and each canvas's
   *  storage is ready (a drawing surface allocates asynchronously): at most
   *  once a display frame, however often a slider moves, and again when the
   *  accent or light/dark changes (the tint is resolved into the pixels). A
   *  picture the stage has since dropped is skipped. */
  #schedulePaint(): void {
    if (this.#paintQueued) return;
    this.#paintQueued = true;
    this.afterMount(() => {
      const environment = mountedEnvironmentOf(this);
      this.#watchTheme(environment);
      if (!environment) {
        this.#paint();
        return;
      }
      this.#cancelPaint = environment.services.scheduler.frame(() => {
        this.#paint();
      });
    });
  }

  #paint(): void {
    this.#paintQueued = false;
    this.#cancelPaint = null;
    const line = this.#tint();
    const region = untrack(() => itemAt(this.#regions.get(), this.#region.get()) ?? null);
    for (const picture of this.#pictures) {
      const { canvas } = picture;
      if (canvas.lifecycle !== "mounted") continue;
      void canvasModes(canvas)
        .whenReady()
        .then(() => {
          if (canvas.lifecycle !== "mounted" || !this.#pictures.includes(picture)) return;
          const pixels = picture.pixels();
          canvasDrawing(canvas).writePixels(region ? outlineRegion(pixels, region, line) : pixels);
        });
    }
  }

  /** Repaints when the environment's accent or light/dark changes. */
  #watchTheme(environment: UiEnvironment | null): void {
    if (environment === this.#themeEnvironment) return;
    this.#unwatchTheme?.();
    this.#unwatchTheme = null;
    this.#themeEnvironment = environment;
    if (environment)
      this.#unwatchTheme = environment.services.preferences.subscribe(() => {
        this.#schedulePaint();
      });
  }

  /** The accent as RGB, resolved where the view is shown (so it is the
   *  user's accent at the time the picture is written). */
  #tint(): readonly [number, number, number] {
    const environment = mountedEnvironmentOf(this);
    if (!environment) return FALLBACK_TINT;
    const hex = resolveColorHex(Color.accent, environment);
    const n = Number.parseInt(hex.slice(1, 7), 16);
    return Number.isNaN(n) ? FALLBACK_TINT : [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  /** Selects the next (or previous) changed area — outlined in every
   *  picture — and scrolls to it. */
  #step(by: number): void {
    const regions = untrack(() => this.#regions.get());
    if (!regions.length) return;
    const at = untrack(() => this.#region.get());
    const next =
      at < 0 ? (by > 0 ? 0 : regions.length - 1) : (at + by + regions.length) % regions.length;
    this.#region.set(next);
    const region = regions[next];
    if (!region) return;
    const zoomed = untrack(() => this.#shown.get()) === "zoom";
    const scale = zoomed ? untrack(() => this.#zoom.get()) : 1;
    if (this.lifecycle !== "mounted") return;
    const view = this.#stageSize;
    // Zoom centres the area; the other modes bring its top-left in.
    const left = zoomed
      ? (region.x + region.width / 2) * scale - view.width / 2
      : region.x * scale - 16;
    const top = zoomed
      ? (region.y + region.height / 2) * scale - view.height / 2
      : region.y * scale - 16;
    this.#stage.scrollTo(Math.max(0, left), Math.max(0, top));
  }
}

/** "x, y — expected r,g,b,a — actual r,g,b,a" for the pixel at x, y. */
function readout(value: ImageDiffValue, x: number, y: number): string {
  const show = (pixel: readonly number[] | null) => (pixel ? pixel.join(",") : "—");
  const expected = value.expected ? ` — expected ${show(pixelAt(value.expected, x, y))}` : "";
  return `${String(x)}, ${String(y)}${expected} — actual ${show(pixelAt(value.actual, x, y))}`;
}
