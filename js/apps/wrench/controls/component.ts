// Components — controls with no run-time widget (VB6's Timer and
// CommonDialog). At design time each is a fixed-size tile the user can place,
// select and move (never resize); at run time the form shows nothing and the
// component exists only as its Wren object. The tile is the same retained
// widget in both modes, so the registry contract stays one `build`.

import { Box, Icon, buttonColor, foregroundColor } from "../../../../sdk/gui/toolkit.ts";
import { controlInstance } from "./instance.ts";
import { GROUP_SPEC, type ControlInstance, type PropSpec, type PropValue } from "./types.ts";

/** Components are one fixed size (a VB6 tile). */
export const COMPONENT_SIZE = { width: 32, height: 32 } as const;

/** The rows every component shows: (Name), Left, Top and Tag. */
export const COMPONENT_PROPS: readonly PropSpec[] = [
  {
    key: "name",
    label: "(Name)",
    kind: "text",
    description:
      "The identifier code uses for this component. Starts with a capital letter; letters, digits and underscores only.",
  },
  {
    key: "left",
    label: "Left",
    kind: "number",
    description: "Where the tile sits on the form at design time. It is not shown at run time.",
  },
  {
    key: "top",
    label: "Top",
    kind: "number",
    description: "Where the tile sits on the form at design time. It is not shown at run time.",
  },
  {
    key: "tag",
    label: "Tag",
    kind: "text",
    description: "Any text you want to keep with the component; code can read it.",
  },
  GROUP_SPEC,
];

export function componentInstance(
  icon: string,
  props: Readonly<Record<string, PropValue>>,
): ControlInstance {
  const tile = new Box()
    .fill()
    .flexRow()
    .items("center")
    .justify("center")
    .boxBorder()
    .border(foregroundColor(0.45))
    .bg(buttonColor())
    .child(new Icon(icon));
  return controlInstance(tile, props, () => {});
}
