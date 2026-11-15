import { requiredValue as checkedInvariant } from "../../../platform/required-value.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { Box, Button, Input, accentColor, foregroundColor, Text } from "../../../gui/toolkit.ts";
import { customDialog, type DialogParent } from "./open-dialog.ts";
import {
  dateString,
  dateValueError,
  parseDateValue,
  type DateConstraints,
} from "../../../std/date-value.ts";

/** How the date/time picker opens: its kind, limits, starting value and owner. */
export interface DateTimeDialogOptions extends DateConstraints {
  /** The starting value ("YYYY-MM-DD", "HH:MM" or "YYYY-MM-DDTHH:MM"). */
  value?: string;
  /** The dialog's title. */
  title?: string;
  /** The OK button's label. */
  okLabel?: string;
  /** The Cancel button's label. */
  cancelLabel?: string;
  /** The window the dialog is a sheet on; none: a centered screen modal. */
  parent?: DialogParent;
  /** The owner's lifetime: when it aborts the dialog closes unanswered. */
  signal?: AbortSignal;
}

/**
 * A themed calendar and editable date/time field. null cancels; "" clears.
 *
 * @wren-name pickDateTime
 */
export async function dateTimeDialog(options: DateTimeDialogOptions): Promise<string | null> {
  if (options.signal?.aborted) return null;
  const { type } = options;
  const initial = options.value || "";
  const now = new Date();
  const fallback = new Date(0);
  fallback.setUTCFullYear(now.getFullYear(), now.getMonth(), now.getDate());
  const selected =
    parseDateValue("date", initial.split("T")[0] || "") ??
    parseDateValue("date", options.min?.split("T")[0] || "") ??
    fallback.getTime();
  const month = new Date(selected);
  month.setUTCDate(1);
  const body = new Box().flexCol().gap(8).w(304);
  const field = new Input()
    .value(initial)
    .w("100%")
    .ariaLabel(type === "time" ? "Time" : type === "date" ? "Date" : "Date and time");
  field.placeholder(
    type === "date" ? "YYYY-MM-DD" : type === "time" ? "HH:MM" : "YYYY-MM-DDTHH:MM",
  );
  const error = new Text().size(13).foreground(foregroundColor(0.75));
  const heading = new Text().grow().align("center");
  const cells: Button[] = [];
  let start = 0;
  let dialog: ReturnType<typeof customDialog> | undefined;
  function update() {
    const message = dateValueError(field.getValue(), options);
    error.text(message || "");
    dialog?.setPrimaryEnabled(!message);
    for (let index = 0; index < cells.length; index++) {
      const date = new Date(start + index * 86400000);
      const day = dateString(date);
      const cell = checkedInvariant(cells[index], "required cells[index]");
      widgetKernel(cell.text(String(date.getUTCDate()))).semantics({
        label: day,
        pressed: field.getValue().startsWith(day),
      });
      cell.enabled(
        !(date.getUTCFullYear() < 1 || (type === "date" && dateValueError(day, options) !== null)),
      );
      cell.foreground(foregroundColor(date.getUTCMonth() === month.getUTCMonth() ? 1 : 0.45));
      cell.background(field.getValue().startsWith(day) ? accentColor(0.25) : accentColor(0.04));
    }
  }
  function renderMonth() {
    heading.text(
      new Intl.DateTimeFormat(undefined, {
        year: "numeric",
        month: "long",
        timeZone: "UTC",
      }).format(month),
    );
    start = month.getTime() - month.getUTCDay() * 86400000;
    update();
  }
  if (type !== "time") {
    body.child(
      new Box()
        .flexRow()
        .items("center")
        .gap(6)
        .children([
          new Button("‹")
            .w(30)
            .minW(0)
            .padX(0)
            .ariaLabel("Previous month")
            .onClick(() => {
              if (month.getUTCFullYear() === 1 && month.getUTCMonth() === 0) return;
              month.setUTCMonth(month.getUTCMonth() - 1);
              renderMonth();
            }),
          heading,
          new Button("›")
            .w(30)
            .minW(0)
            .padX(0)
            .ariaLabel("Next month")
            .onClick(() => {
              month.setUTCMonth(month.getUTCMonth() + 1);
              renderMonth();
            }),
        ]),
    );
    const weekdays = new Box().flexRow().gap(2);
    for (let day = 0; day < 7; day++) {
      weekdays.child(
        new Text()
          .w(42)
          .minW(0)
          .align("center")
          .text(
            new Intl.DateTimeFormat(undefined, {
              weekday: "narrow",
              timeZone: "UTC",
            }).format(new Date(Date.UTC(2023, 0, 1 + day))),
          ),
      );
    }
    body.child(weekdays);
    for (let row = 0; row < 6; row++) {
      const line = new Box().flexRow().gap(2);
      for (let col = 0; col < 7; col++) {
        const index = row * 7 + col;
        const cell = new Button()
          .w(42)
          .minW(0)
          .h(28)
          .padX(0)
          .onClick(() => {
            const day = dateString(new Date(start + index * 86400000));
            const time = field.getValue().split("T")[1] || "00:00";
            field.value(type === "date" ? day : `${day}T${time}`);
            update();
          });
        cells.push(cell);
        line.child(cell);
      }
      body.child(line);
    }
  }
  body
    .child(field)
    .child(error)
    .child(
      new Button("Clear").onClick(() => {
        field.value("");
        update();
      }),
    );
  field.onInput(() => {
    const number = parseDateValue(type, field.getValue());
    if (number != null && type !== "time") {
      month.setTime(number);
      month.setUTCHours(0, 0, 0, 0);
      month.setUTCDate(1);
    }
    renderMonth();
  });
  renderMonth();
  dialog = customDialog({
    title: options.title || (type === "time" ? "Choose Time" : "Choose Date"),
    body,
    okLabel: options.okLabel,
    cancelLabel: options.cancelLabel,
    parent: options.parent,
    signal: options.signal,
    primaryEnabled: !dateValueError(initial, options),
  });
  update();
  const ok = await dialog.result();
  return ok === true && !dateValueError(field.getValue(), options) ? field.getValue() : null;
}
