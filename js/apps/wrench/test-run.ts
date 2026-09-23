// Test-only: boot a Wrench project on the real Wren VM (js/wren/test-vm.ts)
// over an in-memory stand-in for runtime.ts's host bridge — the same prelude,
// boot, start and dispatch sources, the same coercion and raise-on-set rules,
// the same form lifecycle (load / show / hide / unload) and modal message
// loop. What a test asserts is the Wren the user would run; the windows are
// just flags. Not imported by app code.

import type { MenuItem } from "../../../sdk/gui/menu.ts";
import { createTestVM, type TestVM } from "../../wren/test-vm.ts";
import { CONTROL_TYPES, controlType, type PropValue } from "./controls/registry.ts";
import { findClass, handlerName, handlersFor, outline } from "./code-model.ts";
import {
  bootSource,
  dispatchSource,
  eventObjects,
  menuClickSource,
  preludeForms,
  preludeSource,
  runtimeProps,
  startSource,
  type BootForm,
} from "./prelude.ts";
import { coerceRuntimeValue, listCall, nowPart } from "./run-bridge.ts";
import { STARTUP_MAIN, projectSource, type ProjectDoc } from "./project-model.ts";
import {
  printerEndDoc,
  printerGet,
  printerInit,
  printerNewPage,
  printerPrint,
  printerSet,
  type PrinterDoc,
} from "./print-model.ts";
import type { ControlSpec } from "./form-model.ts";
import { EMPTY_DRAWING, drawCall, penOf, type Drawing } from "./controls/drawing.ts";
import { createRunMenus, menuHandlers, menuMethod } from "./run-menus.ts";

const TYPES = CONTROL_TYPES.map((t) => t.type);

export interface TestRunOptions {
  /** Answers MsgBox.show returns, in order ("ok" once they run out). */
  readonly msgbox?: string[];
  /** Answers InputBox.show returns, in order (null once they run out). */
  readonly inputbox?: (string | null)[];
  /** Files VFS.read/exists/write see, by path. Mutated by VFS.write. */
  readonly files?: Map<string, string>;
}

type ModalEvent = [formId: string, method: string | null, args: unknown[]];

export interface TestRun {
  readonly vm: TestVM;
  /** Every MsgBox prompt ("? prompt" for an InputBox), in order. */
  readonly messages: string[];
  /** Form method calls that reached the host ([form id, name, args]). */
  readonly calls: unknown[][];
  /** Documents Printer.endDoc() sent. */
  readonly printed: PrinterDoc[];
  /** Each PictureBox's drawing, by control name. */
  readonly drawings: ReadonlyMap<string, Drawing>;
  /** Run one event (on the form a control belongs to, or `Form` of a form
   *  named `form` — the first form when none is named) the way runtime.ts
   *  does. The startup form's Form_Load has already run. */
  fire(object: string, event: string, args?: unknown[], form?: string): Promise<number>;
  /** Queue an event for the modal loop that is (or will be) waiting. */
  modal(object: string, event: string, args?: unknown[], form?: string): void;
  /** Queue a click on a form window's close button for the modal loop. */
  modalClose(form: string): void;
  /** Queue something the user does while a modal form waits (typing into
   *  it): it runs when the loop next asks for an event. */
  modalDo(action: () => void): void;
  /** A control's current value. */
  get(name: string, key: string): PropValue;
  /** What the user typing / picking writes back. */
  type(name: string, key: string, value: PropValue): void;
  /** Pick a menu item (by name) on its form, the way a titlebar click or
   *  its shortcut does; returns the interpret's result code. */
  menu(name: string): Promise<number>;
  /** The rows the titlebar menu of `form` (the first form when none is
   *  named) would show now, or the last popup's. */
  menuRows(form?: string): MenuItem[];
  /** Every popup code asked for: [form id, item ids, x, y]. */
  readonly popups: unknown[][];
  /** Names of the forms whose windows are showing. */
  shown(): string[];
  loaded(): string[];
}

/** Compile the project, boot every form, run the startup object. */
export async function startTestRun(p: ProjectDoc, opts: TestRunOptions = {}): Promise<TestRun> {
  const values = new Map<string, Record<string, PropValue>>();
  const owner = new Map<string, { formId: string; control: ControlSpec }>();
  for (const f of p.forms)
    for (const c of f.doc.controls) {
      values.set(c.id, { ...c.props });
      owner.set(c.id, { formId: f.id, control: c });
    }
  const byName = new Map<string, ControlSpec>();
  for (const f of p.forms) for (const c of f.doc.controls) byName.set(c.name, c);
  const forms = new Map(p.forms.map((f) => [f.id, f]));
  const handlers = new Map(
    p.forms.map((f) => [
      f.id,
      handlersFor(outline(f.doc.code), f.doc.form.name, eventObjects(f.doc.controls)),
    ]),
  );
  // Menu items' handlers (`<Name>_Click`, or their Handler method), as the
  // runtime's handler table adds them.
  const menuMethods = new Map(p.forms.map((f) => [f.id, menuHandlers(f.doc, outline(f.doc.code))]));
  const runMenus = createRunMenus(p.forms);
  const popups: unknown[][] = [];
  const loaded = new Set<string>();
  const visible = new Set<string>();
  const captions = new Map(p.forms.map((f) => [f.id, f.doc.form.caption]));
  const messages: string[] = [];
  const msgbox = [...(opts.msgbox ?? [])];
  const inputbox = [...(opts.inputbox ?? [])];
  const files = opts.files ?? new Map<string, string>();
  const pending: (ModalEvent | (() => void))[] = [];
  const calls: unknown[][] = [];
  const printed: PrinterDoc[] = [];
  const drawings = new Map<string, Drawing>();
  // The Printer runs on the runtime's own reducer; endDoc keeps the document.
  let printer = printerInit();

  function formOf(name: string): string {
    const f = p.forms.find((x) => x.doc.form.name === name);
    if (!f) throw new Error(`no form ${name}`);
    return f.id;
  }

  const json =
    (fn: (...args: never[]) => unknown) =>
    (arg: string): string => {
      const parsed: unknown = JSON.parse(arg);
      return JSON.stringify(
        (fn as (...a: unknown[]) => unknown)(...(Array.isArray(parsed) ? parsed : [parsed])) ??
          null,
      );
    };

  const vm = await createTestVM({
    stdlib: true,
    library: preludeSource(preludeForms(p.forms), TYPES),
    methods: {
      "wrench.get": json((id: string, key: string) => {
        const form = forms.get(id);
        if (form)
          return key === "caption"
            ? captions.get(id)
            : key === "name"
              ? form.doc.form.name
              : key === "width" || key === "height"
                ? form.doc.form[key]
                : null;
        // Geometry lives on the spec, as the runtime's live rect does.
        const spec = owner.get(id)?.control;
        if (spec && (key === "left" || key === "top" || key === "width" || key === "height"))
          return { left: spec.x, top: spec.y, width: spec.width, height: spec.height }[key];
        return values.get(id)?.[key] ?? null;
      }),
      "wrench.set": json((id: string, key: string, raw: unknown) => {
        if (forms.has(id)) {
          if (key === "caption") captions.set(id, String(raw));
          return null;
        }
        const { formId, control } = owner.get(id)!;
        const kind = controlType(control.type);
        const prop = runtimeProps(kind.props).find((q) => q.key === key)!;
        const value = coerceRuntimeValue(control.name, prop, raw);
        const before = values.get(id)![key];
        values.get(id)![key] = value;
        if (before === value) return null;
        const rule = kind.firesOnSet?.find((r) => r.prop === key);
        if (!rule || (rule.when !== undefined && rule.when !== value)) return null;
        const method = handlerName(control.name, rule.event);
        return handlers.get(formId)!.has(method) ? method : null;
      }),
      "wrench.call": json((id: string, name: string, args: unknown[]) => {
        // Focus and geometry are the run window's business; nothing to model.
        if (["setFocus", "move", "zOrder", "refresh"].includes(name)) return null;
        if (forms.has(id)) {
          calls.push([id, name, args ?? []]);
          return null;
        }
        // A PictureBox draws through the same reducer the control uses; the
        // test reads the drawing (`drawings`) instead of pixels.
        const { control } = owner.get(id)!;
        if (control.type === "picturebox") {
          calls.push([id, name, args ?? []]);
          const next = drawCall(
            drawings.get(control.name) ?? EMPTY_DRAWING,
            name,
            args ?? [],
            penOf(values.get(id)!),
          );
          drawings.set(control.name, next);
          values.get(id)!.currentX = next.currentX;
          values.get(id)!.currentY = next.currentY;
          return null;
        }
        const state = values.get(id)!;
        const out = listCall(
          owner.get(id)!.control.name,
          {
            list: String(state.list ?? ""),
            listIndex: Number(state.listIndex ?? -1),
            sorted: state.sorted === true,
          },
          name,
          args ?? [],
        );
        state.list = out.state.list;
        state.listIndex = out.state.listIndex;
        return out.result;
      }),
      "wrench.menu": json((op: string, ...args: unknown[]) => {
        const id = String(args[0] ?? "");
        switch (op) {
          case "new":
            return runMenus.create(id);
          case "get":
            return runMenus.get(id, args[1] as Parameters<typeof runMenus.get>[1]);
          case "set":
            runMenus.set(id, args[1] as Parameters<typeof runMenus.set>[1], args[2]);
            return null;
          case "items":
            return runMenus.items(id);
          case "add":
            runMenus.add(id, String(args[1]), typeof args[2] === "number" ? args[2] : null);
            return null;
          case "remove":
            runMenus.remove(id, String(args[1]));
            return null;
          case "clear":
            runMenus.clear(id);
            return null;
          case "popup":
            popups.push([
              id,
              typeof args[1] === "string" ? runMenus.items(args[1]) : args[1],
              args[2],
              args[3],
            ]);
            return null;
          default:
            throw new Error(`Menu has no ${op}`);
        }
      }),
      "wrench.form": json((id: string, what: string) => {
        switch (what) {
          case "load":
            loaded.add(id);
            return null;
          case "show":
            visible.add(id);
            return null;
          case "hide":
            visible.delete(id);
            return null;
          case "unload":
            loaded.delete(id);
            visible.delete(id);
            return null;
          case "visible":
            return visible.has(id);
          default:
            throw new Error(`form has no ${what}`);
        }
      }),
      // The modal loop: the next queued event, or null once the form is gone
      // (or nothing is queued — a test that forgets to close its dialog ends
      // the loop instead of hanging).
      "wrench.modalWait": json((id: string) => {
        while (typeof pending[0] === "function") (pending.shift() as () => void)();
        return visible.has(id) ? (pending.shift() ?? null) : null;
      }),
      "wrench.msgbox": (arg: string) => {
        messages.push((JSON.parse(arg) as { prompt: string }).prompt);
        return JSON.stringify(msgbox.shift() ?? "ok");
      },
      // A fixed instant, so a fixture's clock reads 10:08:30 local time.
      "wrench.now": json((part: string) =>
        nowPart(part, new Date(2003, 8, 23, 10, 8, 30).getTime()),
      ),
      "wrench.inputbox": (arg: string) => {
        messages.push(`? ${(JSON.parse(arg) as { prompt: string }).prompt}`);
        return JSON.stringify(inputbox.shift() ?? null);
      },
      "wrench.printer": json((op: string, key: unknown, value: unknown) => {
        if (op === "print") printer = printerPrint(printer, String(key ?? ""));
        else if (op === "newPage") printer = printerNewPage(printer);
        else if (op === "get") return printerGet(printer, String(key));
        else if (op === "set") printer = printerSet(printer, String(key), value);
        else if (op === "endDoc") {
          const { doc, next } = printerEndDoc(printer);
          printer = next;
          if (doc) printed.push(doc);
        }
        return null;
      }),
      "vfs.exists": (arg: string) => JSON.stringify(files.has(JSON.parse(arg) as string)),
      "vfs.read": (arg: string) => {
        const path = JSON.parse(arg) as string;
        const body = files.get(path);
        if (body === undefined) throw new Error(`ENOENT: ${path}`);
        return JSON.stringify(body);
      },
      "vfs.write": (arg: string) => {
        const { path, body } = JSON.parse(arg) as { path: string; body: string };
        files.set(path, body);
        return JSON.stringify({ path, id: "v_1" });
      },
    },
  });

  const compiled = await vm.interpret(projectSource(p).source);
  if (compiled !== 0) throw new Error(`project did not compile: ${JSON.stringify(vm.errors())}`);
  const boot: BootForm[] = p.forms.map((f) => {
    const cls = findClass(outline(f.doc.code), f.doc.form.name);
    return {
      id: f.id,
      name: f.doc.form.name,
      userConstructor: !!cls?.members.some(
        (m) => m.kind === "constructor" && m.name === "new" && !m.params.length,
      ),
      handlers: [
        ...[...handlers.get(f.id)!.values()].map((h) => ({
          method: h.member.name,
          arity: h.member.params.length,
        })),
        ...[...menuMethods.get(f.id)!].map(([method, arity]) => ({ method, arity })),
      ],
    };
  });
  if ((await vm.interpret(bootSource(boot), { library: true })) !== 0)
    throw new Error(`boot failed: ${JSON.stringify(vm.errors())}`);
  const started = await vm.interpret(
    startSource(p.project.startup === STARTUP_MAIN ? "main" : { form: p.project.startup }),
    { library: true },
  );
  if (started !== 0) throw new Error(`start failed: ${JSON.stringify(vm.errors())}`);

  // `Form` with no form named is the startup form (a one-form sample's).
  const target = (object: string, form?: string) =>
    form !== undefined
      ? formOf(form)
      : object === "Form"
        ? p.forms[0]!.id
        : owner.get(byName.get(object)!.id)!.formId;
  return {
    vm,
    messages,
    calls,
    printed,
    drawings,
    async fire(object, event, args = [], form) {
      const formId = target(object, form);
      const method = handlerName(object, event);
      if (!handlers.get(formId)!.has(method)) return 0;
      return vm.interpret(dispatchSource(formId, method, args), { library: true });
    },
    modal(object, event, args = [], form) {
      pending.push([target(object, form), handlerName(object, event), args]);
    },
    modalClose(form) {
      pending.push([formOf(form), null, []]);
    },
    modalDo(action) {
      pending.push(action);
    },
    get: (name, key) => values.get(byName.get(name)!.id)![key] ?? null,
    type(name, key, value) {
      values.get(byName.get(name)!.id)![key] = value;
    },
    popups,
    async menu(name) {
      const found = p.forms.flatMap((f) => f.doc.menus.map((m) => ({ f, m })));
      const hit = found.find(({ m }) => m.name === name);
      // A code-made item is picked by its text in the last popup.
      const last = popups.at(-1);
      const item = hit
        ? runMenus.item(hit.m.id)!
        : ((last?.[1] as string[] | undefined) ?? [])
            .map((id) => runMenus.item(id)!)
            .find((m) => m.text === name);
      if (!item) throw new Error(`no menu item ${name}`);
      const formId = item.formId ?? (last?.[0] as string);
      const method = item.formId ? menuMethod(item, menuMethods.get(formId)!) : null;
      return vm.interpret(menuClickSource(formId, item.id, method), { library: true });
    },
    menuRows(form) {
      const formId = form !== undefined ? formOf(form) : p.forms[0]!.id;
      return runMenus.rows(runMenus.top(formId), () => {});
    },
    shown: () => p.forms.filter((f) => visible.has(f.id)).map((f) => f.doc.form.name),
    loaded: () => p.forms.filter((f) => loaded.has(f.id)).map((f) => f.doc.form.name),
  };
}
