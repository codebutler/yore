import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { MenuRow } from "./menu-row.ts";
import { accentColor } from "./widget.ts";
import { colorPaint } from "../../canvas-surface.ts";

test("an open submenu keeps the original open background while highlighted", () => {
  const row = new MenuRow(false, undefined);
  expect(widgetKernel(row).state.semantics.role).toBe("menuitem");

  row.setHighlighted(true);
  expect(widgetKernel(row).state.paint.background).toEqual(colorPaint(accentColor(0.32)));

  row.setOpen(true);
  expect(widgetKernel(row).state.paint.background).toEqual(colorPaint(accentColor(0.18)));
  expect(widgetKernel(row).state.paint.outline).toEqual({
    color: colorPaint(accentColor(0.7)),
    offset: -1,
    pattern: "solid",
    width: 1,
  });
});
