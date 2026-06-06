// Event editor — a choiceDialog form (Save/Cancel/Delete) for create/edit/delete,
// wiring the pc-ui form widgets to editor-util's pure form↔event mapping. The
// recurrence builder (Repeats / On / Ends) shows/hides reactively on the freq
// signal. Uncontrolled inputs feed plain field vars (read on Save); the signals
// (category, freq, byday, rend) drive the reactive slots that re-render on a pick.
//
// DEFERRED (tracked, #79): attendees/invites (#35); the per-instance (exdate)
// "this occurrence vs series" delete prompt for recurring events; the all-day
// time-input disabling + a real date picker (interim: a yyyy-mm-dd text field).
import { VStack, HStack, Text, TextField, TextArea, Checkbox, Radio, Input, Select } from "pc-ui";
import type { ElementSpec, SelectOption } from "pc-ui";
import { createSignal } from "solid";
import { choiceDialog } from "pc-os/dialog";
import type { ChoiceButton } from "pc-os/dialog";
import { openMenu } from "pc-os/menu";
import { now } from "pc-os/time";
import * as store from "./store.ts";
import { CATEGORIES } from "./categories.ts";
import { WEEKDAY_CODES, WEEKDAY_SHORT } from "./date-util.ts";
import { emptyFields, fieldsFromEvent, buildEventData, type EditorFields } from "./editor-util.ts";
import type { CalendarEvent } from "./recurrence.ts";

const FREQ_OPTS: { value: EditorFields["freq"]; label: string }[] = [
  { value: "none", label: "Does not repeat" },
  { value: "WEEKLY", label: "Weekly" },
  { value: "MONTHLY", label: "Monthly" },
  { value: "YEARLY", label: "Yearly" },
];
const unitFor = (f: EditorFields["freq"]): string =>
  f === "WEEKLY" ? "weeks" : f === "MONTHLY" ? "months" : f === "YEARLY" ? "years" : "";

/** An event to edit (may be an expanded instance carrying parentId + originalStart). */
type EditableEvent = CalendarEvent & { parentId?: string; originalStart?: number };

export interface OpenEditorOpts {
  event?: EditableEvent;
  defaultDate?: Date | null;
}

const ROW_LABEL = { width: "78px", flex: "0 0 auto", fontSize: "14px", paddingTop: "3px" };
const FIELD = { flex: "1 1 auto", minWidth: "0" };

/** Open the create/edit dialog. Resolves after Save (persisted) or Cancel (no-op). */
export async function openEditor(opts: OpenEditorOpts = {}): Promise<void> {
  // An expanded instance edits its PARENT series (v1 editor.open resolves via getEvent).
  const passed = opts.event ?? null;
  const existing = passed ? store.getEvent(passed.parentId ?? passed.id) ?? passed : null;
  const isNew = !existing;
  // The expanded instance's rule-position key — for the recurring "this occurrence
  // vs series" delete (v1 editor.js handleDelete). Null when editing the parent /
  // a one-shot event.
  const instanceOriginalStart = passed && typeof passed.originalStart === "number" ? passed.originalStart : null;
  const isRecurring = !!(existing && existing.recur);
  const init: EditorFields = existing ? fieldsFromEvent(existing) : emptyFields(opts.defaultDate ?? null, now());

  // Signals drive the reactive slots (Select label, recurrence show/hide); plain
  // vars back the uncontrolled inputs (read on Save, re-seeded into value= on a
  // slot rebuild — so a typed interval/until/count survives a freq/byday toggle).
  const [category, setCategory] = createSignal(init.category);
  const [freq, setFreq] = createSignal(init.freq);
  const [byday, setByday] = createSignal(init.byday);
  const [rend, setRend] = createSignal(init.rend);
  let title = init.title, location = init.location, notes = init.notes;
  let allDay = init.allDay;
  let startDate = init.startDate, startTime = init.startTime, endDate = init.endDate, endTime = init.endTime;
  let interval = init.interval, until = init.until, count = init.count;

  const catOptions: SelectOption[] = CATEGORIES.map((c) => ({ value: c.key, label: c.label }));
  const categorySlot = (): ElementSpec => (
    <Select
      value={category()}
      options={catOptions}
      width={160}
      onOpen={(e: MouseEvent) => openMenu({ x: e.clientX, y: e.clientY, items: CATEGORIES.map((c) => ({ label: c.label, onSelect: () => setCategory(c.key) })) })}
    />
  );

  const row = (label: string, control: ElementSpec): ElementSpec => (
    <HStack style={{ gap: "8px", alignItems: "flex-start" }}>
      <Text style={ROW_LABEL}>{label}</Text>
      {control}
    </HStack>
  );

  // Recurrence builder — rebuilt on freq/byday/rend change (those drive the
  // show/hide structure + checkbox/radio state); the typed interval/until/count
  // re-seed from their vars on rebuild (no focus-loss: typing them is not tracked).
  const recurSlot = (): ElementSpec => {
    const f = freq();
    return (
      <VStack style={{ gap: "8px", minWidth: "0" }} data-cal-recur="">
        {row("Repeats",
          <HStack style={{ gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
            <Select value={f} options={FREQ_OPTS} width={150} data-cal-ed-freq=""
              onOpen={(e: MouseEvent) => openMenu({ x: e.clientX, y: e.clientY, items: FREQ_OPTS.map((o) => ({ label: o.label, onSelect: () => setFreq(o.value) })) })} />
            {f !== "none" ? (
              <HStack style={{ gap: "4px", alignItems: "center" }}>
                <Text>every</Text>
                <Input type="number" value={String(interval)} style={{ width: "48px" }} onInput={(v: string) => { interval = Math.max(1, Number(v) || 1); }} />
                <Text>{unitFor(f)}</Text>
              </HStack>
            ) : null}
          </HStack>,
        )}
        {f === "WEEKLY"
          ? row("On",
              <HStack style={{ gap: "6px", flexWrap: "wrap" }} data-cal-ed-byday="">
                {WEEKDAY_CODES.map((code, i) => (
                  <HStack style={{ gap: "2px", alignItems: "center" }}>
                    <Checkbox checked={byday().includes(code)} onChange={(c: boolean) => setByday(c ? [...byday(), code] : byday().filter((x) => x !== code))} />
                    <Text>{WEEKDAY_SHORT[i]}</Text>
                  </HStack>
                ))}
              </HStack>,
            )
          : null}
        {f !== "none"
          ? row("Ends",
              <VStack style={{ gap: "4px" }}>
                <HStack style={{ gap: "4px", alignItems: "center" }}><Radio name="cal-rend" checked={rend() === "never"} onChange={(c: boolean) => { if (c) setRend("never"); }} /><Text>Never</Text></HStack>
                <HStack style={{ gap: "4px", alignItems: "center" }}><Radio name="cal-rend" checked={rend() === "on"} onChange={(c: boolean) => { if (c) setRend("on"); }} /><Text>On</Text><TextField value={until} onInput={(v: string) => { until = v; }} /></HStack>
                <HStack style={{ gap: "4px", alignItems: "center" }}><Radio name="cal-rend" checked={rend() === "after"} onChange={(c: boolean) => { if (c) setRend("after"); }} /><Text>After</Text><Input type="number" value={String(count)} style={{ width: "56px" }} onInput={(v: string) => { count = Math.max(1, Number(v) || 1); }} /><Text>times</Text></HStack>
              </VStack>,
            )
          : null}
      </VStack>
    );
  };

  const body = (
    <VStack style={{ gap: "10px", padding: "4px 2px", minWidth: "0" }} data-cal-editor="">
      {row("Title", <TextField style={FIELD} value={init.title} placeholder="(no title)" onInput={(v: string) => { title = v; }} data-cal-ed-title="" />)}
      {row("When",
        <HStack style={{ gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
          <TextField value={init.startDate} onInput={(v: string) => { startDate = v; }} data-cal-ed-startdate="" />
          <TextField value={init.startTime} onInput={(v: string) => { startTime = v; }} />
          <Text>→</Text>
          <TextField value={init.endDate} onInput={(v: string) => { endDate = v; }} />
          <TextField value={init.endTime} onInput={(v: string) => { endTime = v; }} />
        </HStack>,
      )}
      {row("",
        <HStack style={{ gap: "6px", alignItems: "center" }}>
          <Checkbox checked={init.allDay} onChange={(c: boolean) => { allDay = c; }} />
          <Text>All-day</Text>
        </HStack>,
      )}
      <HStack style={{ gap: "8px", alignItems: "flex-start" }}>
        <Text style={ROW_LABEL}>Category</Text>
        {categorySlot}
      </HStack>
      {row("Location", <TextField style={FIELD} value={init.location} onInput={(v: string) => { location = v; }} />)}
      {recurSlot}
      {row("Notes", <TextArea style={FIELD} value={init.notes} rows={4} onInput={(v: string) => { notes = v; }} />)}
    </VStack>
  );

  // Save / Cancel, plus Delete for an existing event (v1 editor's three actions).
  // A recurring series deletes whole here; the per-instance (exdate) skip prompt
  // lands with the recurrence-builder slice (D2, #79).
  const buttons: ChoiceButton[] = [{ label: "Cancel", value: "cancel" }];
  if (existing) buttons.push({ label: "Delete", value: "delete" });
  buttons.push({ label: "Save", value: "save", variant: "primary" });

  const choice = await choiceDialog({ title: isNew ? "New Event" : "Edit Event", body, buttons, width: 500, height: 580 });

  try {
    if (choice === "delete" && existing) {
      // A recurring occurrence asks scope (v1 handleDelete): "this occurrence"
      // exdates the instance's originalStart; "series" deletes the whole event.
      if (isRecurring && instanceOriginalStart != null) {
        const scope = await choiceDialog({
          title: "Delete event",
          body: <Text>Delete this occurrence, or the entire series?</Text>,
          buttons: [
            { label: "Cancel", value: "cancel" },
            { label: "This occurrence", value: "this" },
            { label: "Entire series", value: "series", variant: "primary" },
          ],
          width: 420,
          height: 180,
        });
        if (scope === "this") {
          const exdates = Array.isArray(existing.exdates) ? [...existing.exdates] : [];
          if (!exdates.includes(instanceOriginalStart)) exdates.push(instanceOriginalStart);
          await store.updateEvent(existing.id, { exdates });
        } else if (scope === "series") {
          await store.deleteEvent(existing.id);
        }
        return; // cancel / dismiss → no-op
      }
      await store.deleteEvent(existing.id);
      return;
    }
    if (choice !== "save") return; // Cancel / dismiss
    const fields: EditorFields = {
      title, location, notes, category: category(), allDay,
      startDate, startTime, endDate, endTime,
      freq: freq(), interval, byday: byday(), rend: rend(), until, count,
    };
    const data = buildEventData(fields, existing);
    if (existing) await store.updateEvent(existing.id, data);
    else await store.createEvent(data);
  } catch (e) {
    console.error("[calendar] save/delete event failed", e);
  }
}
