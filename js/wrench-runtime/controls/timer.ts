// Timer — raises its Timer event every Interval milliseconds while Enabled
// (VB6's Timer). A component: a tile at design time, nothing on the running
// form. The runtime owns the clock (every tick goes through the app's process
// record, so End, the run window's × and killApp stop it) and coalesces:
// while one tick's handler is still queued or running, later ticks are
// dropped rather than piling up.

import { COMPONENT_PROPS, COMPONENT_SIZE, componentInstance } from "./component.ts";
import { booleanSpec, numberSpec, type ControlType } from "./types.ts";

export const timer: ControlType = {
  type: "timer",
  label: "Timer",
  icon: "clock",
  namePrefix: "Timer",
  defaultSize: COMPONENT_SIZE,
  minSize: COMPONENT_SIZE,
  props: [
    ...COMPONENT_PROPS,
    numberSpec(
      "interval",
      "Interval",
      "Milliseconds between Timer events. 0 stops the timer, as Enabled = False does.",
      { min: 0 },
    ),
    booleanSpec("enabled", "Enabled", "Whether the timer is running."),
  ],
  events: [
    {
      name: "Timer",
      params: [],
      description: "Interval milliseconds have passed (while Enabled and Interval > 0).",
    },
  ],
  visual: false,
  defaultProps: () => ({ tag: "", group: "", interval: 0, enabled: true }),
  build: (_mode, props) => componentInstance("clock", props),
};
