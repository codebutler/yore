// Test-only: boot a Wrench project on the real Wren VM (js/wren/test-vm.ts)
// with its controls built as runtime.ts builds them and answered by the same
// generated dispatch and the same control host (control-host.ts) — the same
// prelude, boot, start and event sources, the same routing (the form's
// method, then a closure), the same form lifecycle (load / show / hide /
// unload) and dialog message loop. The windows are flags; what stands in
// for them here is only what a window owns: which forms are loaded and
// shown, a form's own properties, focus and stacking (nothing to model).
// What a test asserts is the Wren the user would run. Not imported by app
// code.

import type { MenuItem } from "../../sdk/gui/menu.ts";
import { createTestVM, type TestVM } from "../wren/test-vm.ts";
import type { WrenDebugPause, WrenDebugger } from "../wren/types.ts";
import {
  implement,
  instanceOf,
  stub,
  type ClassDesc,
  type Instance,
} from "../wren/bindings/define.ts";
import type { WrenCallback } from "../wren/bindings/types.ts";
import { wrenLiteral } from "../wren/bindings/dispatch.ts";
import { VFS } from "../wren/generated/system/files/VFS.ts";
import { Clipboard } from "../wren/generated/clipboard/Clipboard.ts";
import { Dialog } from "../wren/generated/system/dialog/Dialog.ts";
import { FilePicker } from "../wren/generated/file-picker/FilePicker.ts";
import { Date as DateDesc } from "../wren/generated/std/time/Date.ts";
import { Timer } from "../wren/generated/std/timers/Timer.ts";
import { TimerHandle } from "../wren/generated/std/timers/TimerHandle.ts";
import { Printer } from "./model/printer.ts";
import { Form } from "./model/form.ts";
import { Program, Screen } from "./model/library.ts";
import { WRENCH_DESCRIPTORS } from "./model/index.ts";
import { controlType, type AnyControlInstance, type PropValue } from "./controls/registry.ts";
import { controlHost } from "./control-host.ts";
import { findClass, handlerName, outline } from "./code-model.ts";
import {
  bootSource,
  formObjects,
  eventSource,
  eventTuple,
  menuClickSource,
  preludeForms,
  preludeSource,
  startSource,
  type BootForm,
  type EventData,
  type EventRoute,
} from "./prelude.ts";
import { STARTUP_MAIN, projectSource, type ProjectDoc } from "./project-model.ts";
import { printerDocument, type PrinterDoc } from "./print-model.ts";
import type { ControlSpec } from "./form-model.ts";
import { DRAWING_METHODS, EMPTY_DRAWING, drawCall, type Drawing } from "./controls/drawing.ts";
import { createRunMenus, menuHosts, menuMethod } from "./run-menus.ts";

/** One moment's local date and time, as the Date value's fields. */
function localFields(ms: number) {
  const d = new Date(ms);
  return {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
    weekday: d.getDay(),
    hour: d.getHours(),
    minute: d.getMinutes(),
    second: d.getSeconds(),
    millisecond: d.getMilliseconds(),
    epoch: d.getTime(),
  };
}

export interface TestRunOptions {
  /** What the Dialog calls that ask return, in order: confirm (true once
   *  they run out), prompt / show / openFile / saveFile / pickColor /
   *  pickFont (null once they run out; show's default is its first button).
   *  alert asks nothing and takes none. */
  readonly answers?: unknown[];
  /** Files VFS.read/exists/write see, by path. Mutated by VFS.write. */
  readonly files?: Map<string, string>;
  /** Start as Step Into from design does (runtime.ts's breakAtFirstLine):
   *  a worker VM with a debugger, the startup interpret armed as a step.
   *  Each stop calls this; it must resume, or the start never returns. */
  readonly stepInto?: (pause: WrenDebugPause, debug: WrenDebugger) => void;
}

/** A dialog loop entry (runtime.ts's ModalEvent). */
type ModalEvent = [formId: string, kind: string, ...rest: unknown[]];

export interface TestRun {
  readonly vm: TestVM;
  /** Every Dialog's message ("? message" for a prompt), in order. */
  readonly messages: string[];
  /** What Clipboard.write put on the clipboard (Clipboard.read reads it). */
  readonly clipboard: { text: string };
  /** Form method calls that reached the host ([form id, name, args]). */
  readonly calls: unknown[][];
  /** Documents Printer.print sent. */
  readonly printed: PrinterDoc[];
  /** The live Timer.every/after timers, in the order made (formId: the form
   *  whose code made it). Nothing ticks by itself: see `tick`. */
  timers(): {
    readonly id: number;
    readonly kind: "every" | "after";
    readonly ms: number;
    readonly enabled: boolean;
    readonly formId: string | null;
  }[];
  /** One tick of timer `id` (as its timeout firing would): runs its block. */
  tick(id: number): Promise<number>;
  /** What the Wren side told the host about drags (F17): ["cancel", serial]
   *  from DragStart's e.cancel(), ["accept", serial, accepted] after DragOver. */
  readonly drags: unknown[][];
  /** Each PictureBox's drawing, by control name. */
  readonly drawings: ReadonlyMap<string, Drawing>;
  /** Run one event (on the form a control belongs to, or `Form` of a form
   *  named `form` — the first form when none is named) the way runtime.ts
   *  does: the form's method for it (the designer's pick, else the
   *  default), then a closure. `data` is what the Event carries beyond its
   *  type (`{ key: "Enter", serial: 1 }`). `object` is a control's name, or
   *  the id of one code made. The startup form's Form_Load has already run. */
  fire(object: string, event: string, data?: object, form?: string): Promise<number>;
  /** The serials whose Event had preventDefault() called (held keys). */
  readonly prevented: number[];
  /** The ids of a form's controls in Tab order — its Group `group`, or all
   *  of them (`this.group` / `this.controls`), those code made included. */
  controls(form: string, group?: string): string[];
  /** Queue an event for the dialog loop that is (or will be) waiting. */
  modal(object: string, event: string, data?: object, form?: string): void;
  /** Queue a click on a form window's close button for the modal loop. */
  modalClose(form: string): void;
  /** Queue something the user does while a modal form waits (typing into
   *  it): it runs when the loop next asks for an event. */
  modalDo(action: () => void): void;
  /** A control's current value (by name, or by id for one code made). */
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

/** One control of the test run: its instance, built as runtime.ts builds
 *  it, and where it is. */
interface TestControl {
  readonly spec: ControlSpec;
  readonly instance: AnyControlInstance;
  rect: { left: number; top: number; width: number; height: number };
  visible: boolean;
  /** The form it is on (null: made with new() and not added, or removed). */
  formId: string | null;
}

/** Compile the project, boot every form, run the startup object. */
export async function startTestRun(p: ProjectDoc, opts: TestRunOptions = {}): Promise<TestRun> {
  const all = new Map<string, TestControl>();
  const byName = new Map<string, ControlSpec>();
  for (const f of p.forms)
    for (const c of f.doc.controls) {
      const kind = controlType(c.type);
      all.set(c.id, {
        spec: c,
        instance: kind.build("run", c.props, { name: c.name, group: c.parent ?? "form" }),
        rect: { left: c.x, top: c.y, width: c.width, height: c.height },
        visible: c.props.visible !== false,
        formId: f.id,
      });
      // Names belong to their form (M2): `Form2.button1` names that form's;
      // a bare name, the first form's that has one.
      byName.set(`${f.doc.form.name}.${c.name}`, c);
      if (!byName.has(c.name)) byName.set(c.name, c);
    }
  const forms = new Map(p.forms.map((f) => [f.id, f]));
  // Every instance method of each form's class (runtime.ts's handlerTable).
  const handlers = new Map(
    p.forms.map((f) => {
      const table = new Map<string, number>();
      for (const m of findClass(outline(f.doc.code), f.doc.form.name)?.members ?? [])
        if (m.kind === "method" && !table.has(m.name)) table.set(m.name, m.params.length);
      return [f.id, table] as const;
    }),
  );
  /** Which (control or form) id has a closure for which event. */
  const listeners = new Map<string, Set<string>>();
  let madeSerial = 0;
  function routeOf(formId: string, controlId: string | null, event: string): EventRoute | null {
    const table = handlers.get(formId)!;
    const spec = controlId === null ? null : all.get(controlId)!.spec;
    const listen = listeners.get(controlId ?? formId)?.has(event) === true;
    const picked = spec?.handlers?.[event];
    let method: string | null = null;
    if (picked !== undefined) method = table.has(picked) ? picked : null;
    else if (!spec || spec.name) {
      const named = handlerName(spec ? spec.name : "Form", event);
      if (table.has(named)) method = named;
    }
    if (method === null && !listen) return null;
    return { method, listen, sender: controlId };
  }
  const idOf = (nameOrId: string) => byName.get(nameOrId)?.id ?? nameOrId;
  const runMenus = createRunMenus(p.forms);
  const menuHost = menuHosts(runMenus);
  const popups: unknown[][] = [];
  const loaded = new Set<string>();
  const visible = new Set<string>();
  const titles = new Map(p.forms.map((f) => [f.id, f.doc.form.text]));
  const messages: string[] = [];
  const answers = [...(opts.answers ?? [])];
  const clipboard = { text: "" };
  const files = opts.files ?? new Map<string, string>();
  const pending: (ModalEvent | (() => void))[] = [];
  const calls: unknown[][] = [];
  const drags: unknown[][] = [];
  const printed: PrinterDoc[] = [];
  const drawings = new Map<string, Drawing>();
  const prevented: number[] = [];
  /** The form whose code runs now (runtime.ts's `current`): a timer made
   *  now belongs to it. */
  let currentForm: string | null =
    p.project.startup === STARTUP_MAIN ? null : (p.project.startup ?? null);
  // A Timer double on a clock that never fires by itself: `tick` runs one
  // (sdk/std/timers.ts's semantics: an `after` runs once, a cancelled or paused
  // timer does not tick). Each timer belongs to the form whose code made it.
  interface FakeTimer {
    readonly id: number;
    readonly kind: "every" | "after";
    ms: number;
    enabled: boolean;
    live: boolean;
    readonly formId: string | null;
    readonly fn: WrenCallback<Record<string, never>>;
  }
  const userTimers: FakeTimer[] = [];
  let timerSerial = 0;
  let blockForm: string | null = null;
  const makeTimer = (
    kind: "every" | "after",
    ms: number,
    fn: WrenCallback<Record<string, never>>,
  ): Instance<typeof TimerHandle> => {
    const t: FakeTimer = {
      id: ++timerSerial,
      kind,
      ms,
      enabled: true,
      live: true,
      formId: currentForm,
      fn,
    };
    userTimers.push(t);
    return instanceOf(TimerHandle, {
      props: {
        interval: { get: () => t.ms, set: (v: number) => void (t.ms = v) },
        enabled: { get: () => t.enabled && t.live, set: (v: boolean) => void (t.enabled = v) },
      },
      methods: { cancel: () => void (t.live = false) },
    });
  };
  /** The block interprets a tick queued (runtime.ts's deliverBlock). */
  let blockRun: Promise<number> = Promise.resolve(0);
  const nextAnswer = <T>(fallback: T): T => (answers.length ? (answers.shift() as T) : fallback);

  function formOf(name: string): string {
    const f = p.forms.find((x) => x.doc.form.name === name);
    if (!f) throw new Error(`no form ${name}`);
    return f.id;
  }

  // ── Host instances: the descriptors' implementations over the maps ──────
  const hostIds = new WeakMap<object, string>();
  const hosts = new Map<string, Instance<ClassDesc>>();

  /** The same host runtime.ts builds for a control, over this run's maps
   *  (no window: focus and stacking are the run window's business). */
  function controlHostOf(c: TestControl): Instance<ClassDesc> {
    const kind = controlType(c.spec.type);
    const host = controlHost(kind.desc, c.instance, {
      name: () => c.spec.name || kind.label,
      rect: () => ({ x: c.rect.left, y: c.rect.top, width: c.rect.width, height: c.rect.height }),
      setRect: (r) => void (c.rect = { left: r.x, top: r.y, width: r.width, height: r.height }),
      visible: () => c.visible,
      setVisible: (on) => void (c.visible = on),
      setEnabled: () => {},
      setFileDrop: () => {},
      tabIndex: () => c.spec.tabIndex,
      focus: () => {},
      setZ: () => {},
      clearOthers: (key, scope) => {
        for (const other of all.values())
          if (
            other !== c &&
            other.spec.type === c.spec.type &&
            other.formId === c.formId &&
            (scope !== "container" || other.spec.parent === c.spec.parent)
          )
            other.instance.set(key, false);
      },
      changed: () => {},
      sizingChanged: () => {},
    });
    // What a test reads back: a PictureBox's drawing (the reducer the
    // control draws with), every drawing call.
    for (const [name, m] of Object.entries(DRAWING_METHODS)) {
      const fn = (host.methods as Record<string, (a: Record<string, unknown>) => unknown>)[name];
      if (!fn) continue;
      (host.methods as Record<string, unknown>)[name] = (a: Record<string, unknown>) => {
        const args = Object.keys(m.params).map((k) => a[k] ?? null);
        while (args.length && args.at(-1) === null) args.pop();
        calls.push([c.spec.id, name, args]);
        const key = c.spec.name;
        drawings.set(
          key,
          drawCall(drawings.get(key) ?? EMPTY_DRAWING, name, args, {
            foreColor: (c.instance.get("foreColor") as string | null) ?? null,
            drawWidth: Number(c.instance.get("drawWidth") ?? 1),
            fontSize: Number(c.instance.get("fontSize") ?? 14),
          }),
        );
        return fn(a);
      };
    }
    return host;
  }

  function formHostOf(formId: string): Instance<ClassDesc> {
    const f = forms.get(formId)!;
    return implement(Form, {
      props: {
        name: { get: () => f.doc.form.name },
        text: { get: () => titles.get(formId)!, set: (text) => void titles.set(formId, text) },
        width: { get: () => f.doc.form.width, set: () => {} },
        height: { get: () => f.doc.form.height, set: () => {} },
        backColor: { get: () => f.doc.form.backColor, set: () => {} },
        allowDrop: { get: () => f.doc.form.allowDrop, set: () => {} },
        controls: { get: () => controlsOn(formId, null).map(hostOf) },
      },
      methods: {
        group: ({ name }) => controlsOn(formId, name).map(hostOf),
        printForm: () => void calls.push([formId, "printForm", []]),
        popup: ({ menu, x, y }) =>
          void popups.push([
            formId,
            Array.isArray(menu) ? menu.map(menuHost.idOf) : runMenus.items(menuHost.idOf(menu)),
            x ?? null,
            y ?? null,
          ]),
      },
    }) as unknown as Instance<ClassDesc>;
  }

  function hostOf(id: string): Instance<ClassDesc> {
    if (runMenus.item(id)) return menuHost.host(id) as unknown as Instance<ClassDesc>;
    let host = hosts.get(id);
    if (host) return host;
    if (forms.has(id)) host = formHostOf(id);
    else {
      const c = all.get(id);
      if (!c) throw new Error("That control is not on a loaded form.");
      host = controlHostOf(c);
    }
    hosts.set(id, host);
    hostIds.set(host, id);
    return host;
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

  const stepInto = opts.stepInto;
  let debug: WrenDebugger | undefined;
  const vm = await createTestVM({
    ...(stepInto
      ? {
          thread: "worker" as const,
          debug: { onPause: (pause: WrenDebugPause) => stepInto(pause, debug!) },
        }
      : {}),
    stdlib: true,
    library: preludeSource(preludeForms(p.forms)),
    methods: {
      // runtime.ts's create / placeControl / listen, over the maps.
      "wrench.create": json((type: string) => {
        const kind = controlType(type);
        const id = `rt_${++madeSerial}`;
        const spec: ControlSpec = {
          id,
          type,
          name: "",
          x: 0,
          y: 0,
          width: kind.defaultSize.width,
          height: kind.defaultSize.height,
          tabIndex: 100000 + madeSerial,
          props: kind.defaultProps(""),
        };
        all.set(id, {
          spec,
          instance: kind.build("run", spec.props, { name: kind.label }),
          rect: { left: 0, top: 0, width: spec.width, height: spec.height },
          visible: true,
          formId: null,
        });
        return id;
      }),
      "wrench.place": json((id: string, formId: string | null) => {
        all.get(id)!.formId = formId;
        return null;
      }),
      "wrench.listen": json((id: string, event: string, on: unknown) => {
        let set = listeners.get(id);
        if (!set) listeners.set(id, (set = new Set()));
        if (on === true) set.add(event);
        else set.delete(event);
        return null;
      }),
      "wrench.prevent": json((serial: number) => {
        prevented.push(serial);
        return null;
      }),
      "wrench.hostStep": json(() => null),
      "wrench.makeMenu": json((text: string) => runMenus.create(String(text))),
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
            // Controls code added go with the form.
            for (const c of all.values())
              if (c.formId === id && c.spec.id.startsWith("rt_")) c.formId = null;
            return null;
          case "visible":
            return visible.has(id);
          default:
            throw new Error(`form has no ${what}`);
        }
      }),
      "wrench.dragCancel": json((serial: unknown) => {
        drags.push(["cancel", serial]);
        return null;
      }),
      "wrench.dragAccept": json((serial: unknown, accepted: unknown) => {
        drags.push(["accept", serial, accepted]);
        return null;
      }),
      // The modal loop: the next queued event, or null once the form is gone
      // (or nothing is queued — a test that forgets to close its dialog ends
      // the loop instead of hanging).
      "wrench.modalWait": json((id: string) => {
        while (typeof pending[0] === "function") (pending.shift() as () => void)();
        return loaded.has(id) ? (pending.shift() ?? null) : null;
      }),
    },
    hosts: {
      bindings: [
        // The VFS members samples use, typed against the descriptor.
        stub(VFS, {
          exists: ({ path }) => files.has(path),
          readText: ({ path }) => {
            const body = files.get(path);
            if (body === undefined) throw new Error(`ENOENT: ${path}`);
            return body;
          },
          writeText: ({ path, text }) => {
            files.set(path, text);
            return { path, id: "v_1", type: "txt", body: text };
          },
        }),
        stub(Clipboard, {
          read: () => clipboard.text,
          write: ({ text }) => void (clipboard.text = text),
        }),
        stub(Dialog, {
          alert: ({ message }) => void messages.push(message),
          confirm: ({ message }) => {
            messages.push(message);
            return nextAnswer(true);
          },
          prompt: ({ message }) => {
            messages.push(`? ${message}`);
            return nextAnswer<string | null>(null);
          },
          show: ({ message, opts }) => {
            messages.push(message);
            return nextAnswer<string | null>(opts?.buttons?.[0] ?? "OK");
          },
          pickColor: () => nextAnswer<string | null>(null),
          pickFont: () => nextAnswer(null),
        }),
        stub(FilePicker, {
          openFile: () => nextAnswer<string | null>(null),
          saveFile: () => nextAnswer<string | null>(null),
        }),
        stub(Timer, {
          every: ({ ms, fn }) => makeTimer("every", ms, fn),
          after: ({ ms, fn }) => makeTimer("after", ms, fn),
        }),
        // A fixed instant, so a fixture's clock reads 10:08:30 local time.
        stub(DateDesc, {
          statics: {
            now: () => localFields(new Date(2003, 8, 23, 10, 8, 30).getTime()),
            fromEpoch: ({ ms }) => localFields(ms),
          },
        }),
        stub(Printer, {
          print: ({ doc, options }) => {
            const printedDoc = printerDocument(doc, options ?? null);
            if (printedDoc) printed.push(printedDoc);
          },
        }),
        implement(Program, {
          props: { title: { get: () => p.forms[0]?.doc.form.name ?? "" }, path: { get: () => "" } },
          end: () => {},
          beep: () => {},
        }),
        implement(Screen, {
          props: { width: { get: () => 1280 }, height: { get: () => 800 } },
        }),
      ],
      classes: WRENCH_DESCRIPTORS.filter((d) => d.kind === "class"),
      instances: {
        resolve: hostOf,
        idOf: (instance) => {
          const id = hostIds.get(instance);
          if (id !== undefined) return id;
          try {
            return menuHost.idOf(instance);
          } catch {
            return undefined;
          }
        },
      },
      callbacks: {
        fire: (id, json) => {
          const fid = blockForm ?? currentForm;
          blockRun = vm.interpret(
            `WrenchHost_.block_(${fid === null ? "null" : wrenLiteral(fid)}, "fire", ${id}, ${wrenLiteral(json)})`,
            { library: true },
          );
        },
        release: (id) => void vm.interpret(`Callbacks_.release(${id})`, { library: true }),
      },
    },
  });

  function controlsOn(formId: string, group: string | null): string[] {
    return [...all.values()]
      .filter((c) => c.formId === formId)
      .filter((c) => group === null || c.instance.get("group") === group)
      .sort((a, b) => a.spec.tabIndex - b.spec.tabIndex)
      .map((c) => c.spec.id);
  }

  debug = vm.debugger;
  const compiled = await vm.interpret(projectSource(p).source);
  if (compiled !== 0) throw new Error(`project did not compile: ${JSON.stringify(vm.errors())}`);
  const boot: BootForm[] = p.forms.map((f) => {
    const cls = findClass(outline(f.doc.code), f.doc.form.name);
    return {
      id: f.id,
      name: f.doc.form.name,
      objects: formObjects(f.doc),
      userConstructor: !!cls?.members.some(
        (m) => m.kind === "constructor" && m.name === "new" && !m.params.length,
      ),
      handlers: [...handlers.get(f.id)!].map(([method, arity]) => ({ method, arity })),
    };
  });
  if ((await vm.interpret(bootSource(boot), { library: true })) !== 0)
    throw new Error(`boot failed: ${JSON.stringify(vm.errors())}`);
  const started = await vm.interpret(
    startSource(p.project.startup === STARTUP_MAIN ? "main" : { form: p.project.startup }),
    { library: true, ...(stepInto ? { debug: true, stepInto: true } : {}) },
  );
  if (started !== 0) throw new Error(`start failed: ${JSON.stringify(vm.errors())}`);

  // `Form` with no form named is the startup form (a one-form sample's).
  const target = (object: string, form?: string) =>
    form !== undefined
      ? formOf(form)
      : object === "Form"
        ? p.forms[0]!.id
        : all.get(idOf(object))!.formId!;
  const senderOf = (object: string) => (object === "Form" ? null : idOf(object));
  return {
    vm,
    messages,
    clipboard,
    calls,
    drags,
    printed,
    drawings,
    prevented,
    // Live views: enabled and ms follow the program's changes.
    timers: () =>
      userTimers
        .filter((t) => t.live)
        .map((t) => ({
          id: t.id,
          kind: t.kind,
          get ms() {
            return t.ms;
          },
          get enabled() {
            return t.enabled && t.live;
          },
          formId: t.formId,
        })),
    async tick(id) {
      const t = userTimers.find((x) => x.id === id);
      if (!t || !t.live || !t.enabled) throw new Error(`timer ${id} is not armed`);
      if (t.kind === "after") t.live = false;
      blockRun = Promise.resolve(0);
      blockForm = t.formId;
      t.fn({});
      blockForm = null;
      return blockRun;
    },
    async fire(object, event, data = {}, form) {
      const formId = target(object, form);
      currentForm = formId;
      const route = routeOf(formId, senderOf(object), event);
      if (!route) return 0;
      return vm.interpret(eventSource(formId, route, { ...data, type: event } as EventData), {
        library: true,
      });
    },
    controls: (form, group) => controlsOn(formOf(form), group ?? null),
    modal(object, event, data = {}, form) {
      const formId = target(object, form);
      const route = routeOf(formId, senderOf(object), event);
      if (route) pending.push(eventTuple(formId, route, { ...data, type: event } as EventData));
    },
    modalClose(form) {
      pending.push([formOf(form), "close"]);
    },
    modalDo(action) {
      pending.push(action);
    },
    get(name, key) {
      const c = all.get(idOf(name))!;
      if (key === "left" || key === "top" || key === "width" || key === "height")
        return c.rect[key];
      return c.instance.get(key);
    },
    type(name, key, value) {
      all.get(idOf(name))!.instance.set(key, value);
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
      const method = item.formId ? menuMethod(item, handlers.get(formId)!) : null;
      currentForm = formId;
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
