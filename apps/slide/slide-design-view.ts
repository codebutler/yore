// The author stack is app composition: layers are ordinary DesignSurface items,
// on the shared Artboard (sunken scrollable backdrop, stack-size handles).
import {
  Artboard,
  SlideObjectView,
  SlidePaintLayer,
  signal,
  computed,
  effect,
  foregroundColor,
  inputColor,
  rgbColor,
  type ArtboardResize,
  type DesignTool,
  type DesignSize,
  type SlideLayer,
  type SlidePaintTool,
  type SlideTextEdit,
  type RichTextContextMenuRequest,
  type EditOperation,
  type ReadSignal,
  type Widget,
  Color,
} from "../../sdk/gui/toolkit.ts";
import type { SlideDesignItem } from "./slide-adapter.ts";
import { STACK_MAX, STACK_MIN, STACK_SNAP } from "./slide-model.ts";

import { perfPhase, perfTrace } from "../../sdk/platform/perf-debug.ts";

interface AuthorState {
  readonly size: DesignSize;
  readonly items: readonly SlideDesignItem[];
  readonly layer: SlideLayer;
  readonly tool: DesignTool;
  readonly paintTool: SlidePaintTool;
  /** The brush colour; a theme colour follows the accent and mode stroke by stroke. */
  readonly paintColor: Color;
  readonly paintSize: number;
  /** Stack-size handles. Off for a read-only YoreLink peer. */
  readonly resizable: boolean;
}

/** The card's distance from the backdrop's bevel (the old stage padding). */
const CARD_MARGIN = 20;

export function buildSlideDesignView(playActive: ReadSignal<boolean>) {
  const state = signal<AuthorState>({
    size: { width: 640, height: 400 },
    items: [],
    layer: "card",
    tool: { kind: "pointer" },
    paintTool: "pencil",
    paintColor: Color.hex("#000000"),
    paintSize: 1,
    resizable: true,
  });
  const selection = signal<string[]>([]);
  let paintChanged: (layer: SlideLayer, paint: string) => void = () => {};
  let textEdited: (layer: SlideLayer, edit: SlideTextEdit) => void = () => {};
  let textContextMenu: (request: RichTextContextMenuRequest) => void = () => {};
  let stackResized: (change: ArtboardResize) => void = () => {};
  const size = computed(() => state.get().size);
  const root = new Artboard();
  const surface = root
    .designSurface<SlideDesignItem>()
    .grid(1)
    .showGrid(false)
    .minItemSize(10)
    .bindSurfaceSize(size)
    // The card face and its edge. The ring and drop shadow are paint only,
    // so the card's box stays exactly the stack size the handles sit on.
    .background(inputColor())
    .shadows([
      { color: foregroundColor(0.3), offsetX: 0, offsetY: 0, blur: 0, spread: 1, inset: false },
      { color: rgbColor(0, 0, 0, 0.2), offsetX: 0, offsetY: 4, blur: 12, spread: 0, inset: false },
    ])
    .bindSelection(selection)
    .onSelectionChange((ids) => {
      selection.set([...ids]);
    })
    .bindTool(computed(() => state.get().tool));
  // Each item's widget, built when it appears (or its content key changes).
  const itemWidget = (item: SlideDesignItem): Widget => {
    const content =
      item.kind === "object"
        ? new SlideObjectView(item.object)
            .onTextContextMenu((request) => {
              textContextMenu(request);
            })
            .bindEditing(
              computed(() => {
                const tool = state.get().tool;
                return tool.kind === "interact" && tool.id === item.id;
              }),
            )
            .onTextEdit((edit) => {
              textEdited(item.layer, edit);
            })
        : new SlidePaintLayer({
            paint: item.paint,
            width: item.width,
            height: item.height,
            active: false,
            tool: "pencil",
            color: Color.hex("#000000"),
            size: 1,
          })
            .bindState(
              computed(() => ({
                paint: item.paint,
                width: item.width,
                height: item.height,
                active: state.get().tool.kind === "interact" && state.get().layer === item.layer,
                tool: state.get().paintTool,
                color: state.get().paintColor,
                size: state.get().paintSize,
              })),
            )
            .onPaintChange((paint) => {
              paintChanged(item.layer, paint);
            });
    return content.bindOpacity(
      computed(() =>
        state.get().layer === item.layer ? 1 : item.layer === "background" ? 0.55 : 0.35,
      ),
    );
  };
  surface
    .onItemNeeded((item) => surface.itemContent(item.id, itemWidget(item)))
    .bindDesignItems(computed(() => state.get().items));
  // The handles propose a stack size: the Artboard's dashed outline previews
  // it, and slide-window.ts applies a commit to the stack as one undo step.
  root
    .surfaceMargin(CARD_MARGIN)
    .bindSurfaceSize(size)
    .onSurfaceResize((change) => {
      stackResized(change);
    })
    .bindVisible(computed(() => !playActive.get()));
  const resizable = computed(() => state.get().resizable);
  root.own(
    effect(() => {
      if (resizable.get()) root.resizable({ snap: STACK_SNAP, min: STACK_MIN, max: STACK_MAX });
      else root.noResize();
    }),
  );
  return {
    root,
    surface,
    selection,
    update: (value: AuthorState) => {
      perfTrace(
        "yore.designSurface.perfDebug",
        "design-surface",
        () => {
          state.set(value);
        },
        () => {
          perfPhase("flush", () => {
            surface.flush();
          });
          perfPhase("layout", () => surface.measure());
        },
      );
    },
    onPaintChange: (fn: (layer: SlideLayer, paint: string) => void) => {
      paintChanged = fn;
    },
    onTextEdit: (fn: (layer: SlideLayer, edit: SlideTextEdit) => void) => {
      textEdited = fn;
    },
    onTextContextMenu: (fn: (request: RichTextContextMenuRequest) => void) => {
      textContextMenu = fn;
    },
    onStackResize: (fn: (change: ArtboardResize) => void) => {
      stackResized = fn;
    },
    /** The standard editing commands (Undo, Redo) this surface performs while
     *  it has the focus, and what runs when one is chosen. */
    answerEditCommands: (
      operations: ReadSignal<readonly EditOperation[]>,
      run: (operation: EditOperation) => void,
    ) => {
      root.bindEditOperations(operations).onEditCommand(run);
    },
  };
}
export type SlideDesignView = ReturnType<typeof buildSlideDesignView>;
