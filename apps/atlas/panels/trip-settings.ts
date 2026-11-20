// Trip Settings…: the Directions panel's ⋯ menu opens this dialog over the
// Atlas window. It edits the departure time, fuel economy and price, and the
// driving hours per day (directions-model.ts validates them); OK makes them the
// trip's (one "Trip Settings" edit) and the user's default for new trips
// (prefs "atlas"/"trip"); a running route re-plans.

import {
  Box,
  FormRow,
  Input,
  Text,
  foregroundColor,
  warningColor,
} from "../../../sdk/gui/toolkit.ts";
import { customDialog } from "../../../sdk/system/dialog.ts";
import { signal } from "../../../sdk/std/signal.ts";
import type { AtlasContext } from "../context.ts";
import { tripFields, validateTrip, type TripFields } from "../directions-model.ts";
import type { TripSettings } from "../trip.ts";

export async function openTripSettings(ctx: AtlasContext): Promise<void> {
  const fields = signal<TripFields>(tripFields(ctx.directions.trip.get()));
  const error = new Text("").size(13).foreground(warningColor());

  const field = (key: keyof TripFields, label: string, unit: string, width: number): Box => {
    const input = new Input()
      .ariaLabel(label)
      .value(fields.get()[key])
      .w(width)
      .onInput((v) => {
        fields.set({ ...fields.get(), [key]: v });
        check();
      });
    if (key === "depart") input.placeholder("08:00");
    else input.inputMode("numeric");
    return new Box()
      .flexRow()
      .items("center")
      .gap(6)
      .children([input, new Text(unit).foreground(foregroundColor(0.7))]);
  };
  const row = (label: string, key: keyof TripFields, unit: string): FormRow =>
    new FormRow(label, field(key, label, unit, 70), {
      labelWidth: 130,
      labelAlign: "left",
      gap: 8,
      align: "center",
    });

  const body = new Box()
    .flexCol()
    .gap(8)
    .minW(330)
    .children([
      row("Departure time", "depart", "the next day"),
      row("Fuel economy", "mpg", "mpg"),
      row("Fuel price", "price", "$ per gallon"),
      row("Driving per day", "hours", "hours"),
      new Text("Trips leave the day after today; only the time of day can change for now.")
        .size(13)
        .foreground(foregroundColor(0.7)),
      error,
    ]);

  const dialog = customDialog({ title: "Trip Settings", body, okLabel: "OK", parent: ctx.window });
  function check(): void {
    const { error: message } = validateTrip(fields.get());
    error.text(message ?? "");
    dialog.setPrimaryEnabled(!message);
  }
  // The trip may have turned read only while the dialog was up.
  if ((await dialog.result()) !== true || !ctx.trip.editable.get()) return;
  const { trip } = validateTrip(fields.get());
  if (!trip) return;
  const before = ctx.directions.trip.get();
  // Saved as the user's default for new trips too.
  ctx.directions.setTrip(trip);
  const changed = (Object.keys(trip) as (keyof TripSettings)[]).some((k) => before[k] !== trip[k]);
  if (changed) ctx.trip.edited("Trip Settings", "settings");
}
