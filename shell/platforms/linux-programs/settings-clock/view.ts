// The computer's time zone, what sets its clock, and how the time is written.
// systemd-timedated does the first two; the clock itself is the taskbar's.
import { environmentOf } from "../../../../sdk/gui/environment.ts";
import {
  Box,
  Button,
  Checkbox,
  computed,
  foregroundColor as fg,
  Frame,
  Input,
  openQuickOpen,
  Select,
  signal,
  Text,
  type Window,
} from "../../../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../../../sdk/gui/view.ts";
import { systemClockHost, type SystemClock } from "../../../../sdk/platform/system-clock.ts";
import { alertDialog } from "../../../../sdk/system/dialog.ts";
import {
  hourChoice,
  onHoursChange,
  setHourChoice,
  type HourChoice,
} from "../../../../sdk/system/time-format.ts";
import { note, PANEL_WIDTH, row, rows } from "../panel-parts.ts";
import { fieldsOf, momentOf, zoneOffset, zonePlace } from "./zones.ts";

export function buildClockView(win: Window): { dispose(): void } {
  const { dispose } = mountView(win, clockView);
  return { dispose };
}

function clockView(cx: ViewCx): { root: Window } {
  const { window: win } = cx;
  const over = new AbortController();
  onCleanup(() => {
    over.abort();
  });
  const host = systemClockHost();
  /** Undefined until it answers. */
  const clock = signal<SystemClock | null | undefined>(host ? undefined : null);
  if (host)
    onCleanup(
      host.follow((now) => {
        clock.set(now);
      }),
    );
  const hours = signal(hourChoice());
  onHoursChange(
    () => {
      hours.set(hourChoice());
    },
    { signal: over.signal },
  );

  /** While the user is asked whether it may be done. */
  const asked = signal(false);
  const ready = computed(() => !asked.get() && Boolean(clock.get()));
  const does = (change: () => Promise<boolean>, what: string) => {
    asked.set(true);
    change()
      .catch(async (error: unknown) => {
        console.error("[clock]", error);
        await alertDialog(
          `${what} ${error instanceof Error ? error.message : String(error)}`.trim(),
          { title: "Date & Time", parent: win, signal: over.signal },
        );
      })
      .finally(() => {
        asked.set(false);
      })
      .catch(() => {});
  };

  const first = fieldsOf(new Date());
  const date = new Input().type("date").value(first.date).w(130).ariaLabel("Date");
  const time = new Input().type("time").value(first.time).w(80).ariaLabel("Time");
  const byHand = computed(() => clock.get() !== undefined && clock.get()?.network !== true);
  const network = new Checkbox("The network sets the clock")
    .bindChecked(computed(() => clock.get()?.network === true))
    .bindEnabled(computed(() => ready.get() && clock.get()?.network !== null))
    .onChange((on) => {
      // Shown once it is so.
      network.checked(clock.get()?.network === true);
      const now = fieldsOf(new Date());
      date.value(now.date);
      time.value(now.time);
      if (host) does(() => host.setNetwork(on), "The clock's setting was not changed.");
    });
  const set = new Button("Set").minW(0).onClick(() => {
    const at = momentOf(date.getValue(), time.getValue());
    if (!at) {
      void alertDialog("There is no such day or time.", {
        title: "Date & Time",
        parent: win,
        signal: over.signal,
      });
      return;
    }
    if (host) does(() => host.setTime(at), "The clock was not set.");
  });

  const zone = computed(() => clock.get()?.zone ?? "");
  const choose = new Button("Choose…").minW(0).bindEnabled(ready);
  choose.onClick(() => {
    if (!host) return;
    host
      .zones()
      .then((zones) => {
        if (over.signal.aborted) return;
        openQuickOpen(
          {
            anchor: win.measure(),
            placeholder: "A city near you",
            empty: "No such place",
            width: PANEL_WIDTH,
            items: zones.map((id) => {
              const { place, region } = zonePlace(id);
              return { id, label: place, detail: region };
            }),
          },
          environmentOf(choose),
        ).onPick(({ id }) => {
          if (id !== zone.get()) does(() => host.setZone(id), "The time zone was not changed.");
        });
      })
      .catch((error: unknown) => {
        console.error("[clock] no zones", error);
        void alertDialog("The computer's list of time zones cannot be read.", {
          title: "Date & Time",
          parent: win,
          signal: over.signal,
        });
      });
  });

  const has = computed(() => clock.get() !== null);
  return {
    root: win
      .title("Date & Time")
      .flexCol()
      .gap(12)
      .p(12)
      .child(note("The computer's clock cannot be set from here.").bindHidden(has))
      .child(
        new Frame()
          .section("clock", "Clock")
          .bindVisible(has)
          .child(
            rows(
              network,
              note("").bindText(
                computed(() => {
                  const now = clock.get();
                  if (!now) return "";
                  if (now.network === null)
                    return "Nothing on this computer asks the network for the time.";
                  if (!now.network) return "Set it here. Off, it slowly goes wrong.";
                  return now.synchronized
                    ? "It is right: the network was asked."
                    : "The network has not answered yet.";
                }),
              ),
              new Box()
                .flexRow()
                .items("center")
                .gap(8)
                .bindVisible(byHand)
                .child(date)
                .child(time)
                .child(set.bindEnabled(ready)),
            ),
          ),
      )
      .child(
        new Frame()
          .section("map-pin", "Time zone")
          .bindVisible(has)
          .child(
            rows(
              new Box()
                .flexRow()
                .items("center")
                .gap(8)
                .child(
                  new Text()
                    .size(16)
                    .grow()
                    .minW(0)
                    .nowrap()
                    .ellipsis()
                    .bindText(
                      computed(() => {
                        const { place, region } = zonePlace(zone.get());
                        return region ? `${place}, ${region}` : place;
                      }),
                    ),
                )
                .child(
                  new Text()
                    .size(14)
                    .foreground(fg(0.65))
                    .bindText(
                      computed(() => (zone.get() ? zoneOffset(zone.get(), Date.now()) : "")),
                    ),
                )
                .child(choose),
              note("Everybody on this computer has the same one."),
            ),
          ),
      )
      .child(
        new Frame().section("list-box", "Hours").child(
          rows(
            row(
              "Write them with",
              new Select()
                .grow()
                .minW(0)
                .ariaLabel("Hours")
                .entries([
                  { value: "auto", label: "What the language has" },
                  { value: "12", label: "12 hours, AM and PM" },
                  { value: "24", label: "24 hours" },
                ])
                .bindValue(hours)
                .onChange((value) => {
                  setHourChoice(value as HourChoice);
                  hours.set(hourChoice());
                }),
            ),
          ),
        ),
      ),
  };
}
