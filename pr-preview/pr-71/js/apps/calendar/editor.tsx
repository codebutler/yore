// Event editor (Slice D1a) — a customDialog form for create/edit, wiring the
// pc-ui form widgets to editor-util's pure form↔event mapping. Uncontrolled
// inputs feed field signals (read on Save); only the category Select needs a
// reactive slot (its closed label reflects the pick). Save → store.create/update.
//
// DEFERRED (tracked, #79): Delete (needs a 3-way dialog or chip context-menu —
// D1b), the recurrence-rule builder (D2), attendees/invites (#35), the all-day
// time-input disabling + a real date picker (interim: a yyyy-mm-dd text field).
import { VStack, HStack, Text, TextField, TextArea, Checkbox, Select } from "pc-ui";
import type { ElementSpec, SelectOption } from "pc-ui";
import { createSignal } from "solid";
import { choiceDialog } from "pc-os/dialog";
import type { ChoiceButton } from "pc-os/dialog";
import { openMenu } from "pc-os/menu";
import { now } from "pc-os/time";
import * as store from "./store.ts";
import { CATEGORIES } from "./categories.ts";
import { emptyFields, fieldsFromEvent, buildEventData, type EditorFields } from "./editor-util.ts";
import type { CalendarEvent } from "./recurrence.ts";

/** An event to edit (may be an expanded instance carrying parentId). */
type EditableEvent = CalendarEvent & { parentId?: string };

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
  const init: EditorFields = existing ? fieldsFromEvent(existing) : emptyFields(opts.defaultDate ?? null, now());

  const [category, setCategory] = createSignal(init.category);
  let title = init.title, location = init.location, notes = init.notes;
  let allDay = init.allDay;
  let startDate = init.startDate, startTime = init.startTime, endDate = init.endDate, endTime = init.endTime;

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
      {row("Notes", <TextArea style={FIELD} value={init.notes} rows={5} onInput={(v: string) => { notes = v; }} />)}
    </VStack>
  );

  // Save / Cancel, plus Delete for an existing event (v1 editor's three actions).
  // A recurring series deletes whole here; the per-instance (exdate) skip prompt
  // lands with the recurrence-builder slice (D2, #79).
  const buttons: ChoiceButton[] = [{ label: "Cancel", value: "cancel" }];
  if (existing) buttons.push({ label: "Delete", value: "delete" });
  buttons.push({ label: "Save", value: "save", variant: "primary" });

  const choice = await choiceDialog({ title: isNew ? "New Event" : "Edit Event", body, buttons, width: 480, height: 460 });

  try {
    if (choice === "delete" && existing) {
      await store.deleteEvent(existing.id);
      return;
    }
    if (choice !== "save") return; // Cancel / dismiss
    const fields: EditorFields = {
      title, location, notes, category: category(), allDay,
      startDate, startTime, endDate, endTime,
      freq: init.freq, interval: init.interval, byday: init.byday, rend: init.rend, until: init.until, count: init.count,
    };
    const data = buildEventData(fields, existing);
    if (existing) await store.updateEvent(existing.id, data);
    else await store.createEvent(data);
  } catch (e) {
    console.error("[calendar] save/delete event failed", e);
  }
}
