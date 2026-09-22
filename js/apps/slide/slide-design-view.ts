// The author stack is app composition: layers are ordinary DesignSurface items.
import {
  Box,
  DesignSurface,
  SlideObjectView,
  SlidePaintLayer,
  signal,
  computed,
  foregroundColor,
  inputColor,
  rgbColor,
  type DesignTool,
  type DesignSize,
  type SlideLayer,
  type SlidePaintTool,
  type SlideTextEdit,
  type ReadSignal,
} from "../../../sdk/gui/toolkit.ts";
import type { SlideDesignItem } from "./slide-adapter.ts";

import { perfPhase, perfTrace } from "../../../sdk/platform/perf-debug.ts";

interface AuthorState {
  readonly size: DesignSize;
  readonly items: readonly SlideDesignItem[];
  readonly layer: SlideLayer;
  readonly tool: DesignTool;
  readonly paintTool: SlidePaintTool;
  readonly paintColor: string;
  readonly paintSize: number;
}

export function buildSlideDesignView(playActive: ReadSignal<boolean>) {
  const state = signal<AuthorState>({
    size: { width: 640, height: 400 },
    items: [],
    layer: "card",
    tool: { kind: "pointer" },
    paintTool: "pencil",
    paintColor: "#000000",
    paintSize: 1,
  });
  const selection = signal<string[]>([]);
  let paintChanged: (layer: SlideLayer, paint: string) => void = () => {};
  let textEdited: (layer: SlideLayer, edit: SlideTextEdit) => void = () => {};
  const surface = new DesignSurface()
    .grid(1)
    .showGrid(false)
    .minItemSize(10)
    .bindSize(computed(() => state.get().size))
    .bindSelection(selection)
    .bindTool(computed(() => state.get().tool))
    .bindItems(
      computed(() => state.get().items),
      (item) => {
        const content =
          item.kind === "object"
            ? // Present mode: DesignSurface owns selection chrome. Author mode
              // would append a `.slide-resize` handle this sheet does not place.
              new SlideObjectView(item.object, "present")
                .bindEditing(
                  computed(() => {
                    const tool = state.get().tool;
                    return tool.kind === "interact" && tool.id === item.id;
                  }),
                )
                .onTextEdit((edit) => textEdited(item.layer, edit))
            : new SlidePaintLayer({
                paint: item.paint,
                width: item.width,
                height: item.height,
                active: false,
                tool: "pencil",
                color: "#000000",
                size: 1,
              })
                .bindState(
                  computed(() => ({
                    paint: item.paint,
                    width: item.width,
                    height: item.height,
                    active:
                      state.get().tool.kind === "interact" && state.get().layer === item.layer,
                    tool: state.get().paintTool,
                    color: state.get().paintColor,
                    size: state.get().paintSize,
                  })),
                )
                .onPaintChange((change) => paintChanged(item.layer, change.paint));
        return content.bindOpacity(
          computed(() =>
            state.get().layer === item.layer ? 1 : item.layer === "background" ? 0.55 : 0.35,
          ),
        );
      },
    );
  const frame = new Box()
    .relative()
    .shrink(0)
    .bg(inputColor())
    .border(foregroundColor(0.3))
    .shadow(rgbColor(0, 0, 0, 0.2), 0, 4, 12)
    .child(surface);
  const root = new Box()
    .grow()
    .minH(0)
    .overflow("auto")
    .flexRow()
    .items("center")
    .justify("center")
    .bg(foregroundColor(0.06))
    .p(20)
    .child(frame)
    .bindVisible(computed(() => !playActive.get()));
  return {
    root,
    surface,
    selection,
    update: (value: AuthorState) =>
      perfTrace(
        "yore.designSurface.perfDebug",
        "design-surface",
        () => state.set(value),
        () => {
          perfPhase("flush", () => surface.flush());
          perfPhase("layout", () => surface.measure());
        },
      ),
    onPaintChange: (fn: (layer: SlideLayer, paint: string) => void) => {
      paintChanged = fn;
    },
    onTextEdit: (fn: (layer: SlideLayer, edit: SlideTextEdit) => void) => {
      textEdited = fn;
    },
  };
}
export type SlideDesignView = ReturnType<typeof buildSlideDesignView>;
