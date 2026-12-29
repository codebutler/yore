// What the settings panels of the Linux desktop are built of.
import {
  Box,
  foregroundColor as fg,
  FormRow,
  Slider,
  Text,
  type Widget,
  type Window,
} from "../../../sdk/gui/toolkit.ts";
import type { ReadSignal } from "../../../sdk/std/signal.ts";
import type { AppFactoryContext } from "../../../sdk/system/apps.ts";
import { toolkitApp } from "../../../sdk/system/windows/toolkit-app.ts";

/** The width of what a panel's sections hold. */
export const PANEL_WIDTH = 370;

/** A panel's window: one, as large as what it holds. */
export function panelApp(
  context: AppFactoryContext,
  options: { readonly app: string; readonly title: string },
  build: (win: Window) => { dispose(): void },
) {
  return toolkitApp(
    context,
    {
      app: options.app,
      title: options.title,
      label: options.title,
      singleton: true,
      minimized: true,
      noResize: true,
      noMaximize: true,
    },
    build,
    {
      onQuit: (view) => {
        view.dispose();
      },
    },
  );
}

/** Says something about the choices above it. */
export const note = (text: string) =>
  new Text(text).size(14).foreground(fg(0.65)).lineHeight(1.3).w(PANEL_WIDTH);

/** A choice and its name. */
export const row = (label: string, ...controls: Widget[]) =>
  new FormRow(label, controls, { labelWidth: 150, gap: 8, labelAlign: "left" });

/** What a section holds, one under the other. */
export const rows = (...widgets: readonly Widget[]) => {
  const box = new Box()
    .flexCol()
    .gap(8)
    .p(8)
    .w(PANEL_WIDTH + 16);
  for (const each of widgets) box.child(each);
  return box;
};

/** A slider between two words. */
export function range(options: {
  readonly label: string;
  readonly from: string;
  readonly to: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly value: ReadSignal<number>;
  /** Hears each value on the way, too. */
  readonly live?: boolean;
  readonly change: (value: number) => void;
}): Widget {
  const end = (text: string) => new Text(text).size(14).foreground(fg(0.65)).flexNone();
  const slider = new Slider({ min: options.min, max: options.max, step: options.step })
    .grow()
    .minW(0)
    .ariaLabel(options.label)
    .bindValue(options.value);
  if (options.live) slider.onInput(options.change);
  else slider.onChange(options.change);
  return row(
    options.label,
    new Box()
      .flexRow()
      .items("center")
      .gap(6)
      .grow()
      .minW(0)
      .child(end(options.from))
      .child(slider)
      .child(end(options.to)),
  );
}
