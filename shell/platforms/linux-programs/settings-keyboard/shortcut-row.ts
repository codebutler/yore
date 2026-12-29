// A line of the list of shortcuts: what the keys do, and which they are.
import { Box, Text } from "../../../../sdk/gui/toolkit.ts";

export const shortcutRow = (does: string, keys: string): Box =>
  new Box()
    .flexRow()
    .gap(8)
    .child(new Text(does).size(16).grow().minW(0))
    .child(new Text(keys).size(16).flexNone().padR(8));
