import Yoga, {
  Align,
  BoxSizing,
  Direction,
  Display,
  Edge,
  Errata,
  FlexDirection,
  GridTrackType,
  Gutter,
  Justify,
  PositionType,
  Wrap,
  MeasureMode,
} from "../../../vendor/yoga/yoga.mjs";
import type { LayoutYogaEngine } from "./yoga-engine.ts";

export const wasmYogaEngine: LayoutYogaEngine = {
  values: {
    Align,
    BoxSizing,
    Direction,
    Display,
    Edge,
    FlexDirection,
    GridTrackType,
    Gutter,
    Justify,
    PositionType,
    Wrap,
    MeasureMode,
  },
  create() {
    const config = Yoga.Config.create();
    try {
      config.setPointScaleFactor(0);
      config.setErrata(config.getErrata() & ~Errata.FlexFirstPassUsesRunningTotals);
      return { config, node: Yoga.Node.createWithConfig(config) };
    } catch (error) {
      config.dispose();
      throw error;
    }
  },
};
