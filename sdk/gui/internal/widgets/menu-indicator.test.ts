import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { MenuIndicator } from "./menu-indicator.ts";

test("menu indicators use semantic icons for every radio and checkbox state", () => {
  const radio = new MenuIndicator("radio", false);
  const check = new MenuIndicator("check", false);

  expect(widgetKernel(radio).snapshot()).toMatchObject({
    kind: "icon",
    state: { content: { icon: "circle" }, paint: { opacity: 0.35 } },
  });
  expect(widgetKernel(check).snapshot()).toMatchObject({
    kind: "icon",
    state: { content: { icon: "checkbox" }, paint: { opacity: 0.45 } },
  });

  radio.setCurrent(true);
  check.setCurrent(true);

  expect(widgetKernel(radio).snapshot()).toMatchObject({
    kind: "icon",
    state: { content: { icon: "radio-on" }, paint: { opacity: 1 } },
  });
  expect(widgetKernel(check).snapshot()).toMatchObject({
    kind: "icon",
    state: { content: { icon: "checkbox-on" }, paint: { opacity: 1 } },
  });
});
