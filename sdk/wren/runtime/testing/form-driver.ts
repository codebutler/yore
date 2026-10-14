// A FormDriver (sdk/system/testing/internal/host.ts) over a running program:
// what a Wren test's TestForm does to one form, as its user would. Controls
// are found by name on THIS form (two forms may each have an `ok`); driving
// a hidden or disabled one fails, naming it. Every action waits for what it
// started to finish (`settled`) and fails with the program's own error when
// a handler it ran aborted.
//
// Not simulated: the toolkit's own key activation. `press` delivers KeyDown
// and KeyUp to the focused control's (or the form's) handler route only, so
// Enter or Space on a focused Button or Checkbox does not click it.

import type { FormDriver } from "../../../system/testing/internal/host.ts";
import type { ProgramHost } from "./program-host.ts";

/** Each running program's drivers, by form name: one form is one driver,
 *  so a test's TestForm for it is one Wren object however it was reached. */
const driversOf = new WeakMap<ProgramHost, Map<string, FormDriver>>();

/** Drive form `formName` of the running program `host` (the same driver
 *  each time for one host and form). */
export function createFormDriver(host: ProgramHost, formName: string): FormDriver {
  let drivers = driversOf.get(host);
  if (!drivers) driversOf.set(host, (drivers = new Map()));
  let driver = drivers.get(formName);
  if (!driver) drivers.set(formName, (driver = makeDriver(host, formName)));
  return driver;
}

function makeDriver(host: ProgramHost, formName: string): FormDriver {
  const formId = host.formId(formName);

  const idOf = (name: string): string => {
    const id = host.controlId(name, formId);
    if (id === null) throw new Error(`${formName} has no control "${name}"`);
    return id;
  };
  /** A control the user can reach: on this form, shown and enabled. */
  const reachable = (name: string): string => {
    const id = idOf(name);
    if (host.get(id, "visible") === false) throw new Error(`${name} is hidden`);
    if (host.get(id, "enabled") === false) throw new Error(`${name} is disabled`);
    return id;
  };

  /** Run one step of an action and settle what it queued; a nonzero result
   *  is the program's own runtime error, named by what the test did. */
  async function act(what: string, step: () => Promise<number>): Promise<void> {
    const before = host.vm.errors().length;
    // Settled either way: what a failing handler queued lands before the
    // failure reaches the test (and its afterEach).
    const stepped = await step();
    const queued = await host.settled();
    const rc = stepped || queued;
    if (rc === 0) return;
    const added = host.vm.errors().slice(before);
    const runtime = added.filter((e) => e.type === 1);
    const messages = (runtime.length ? runtime : added).map((e) => e.message);
    throw new Error(`${what} failed: ${messages.join("; ") || `result ${rc}`}`);
  }

  const pointerEvent = { down: "MouseDown", move: "MouseMove", up: "MouseUp" } as const;
  // Handlers read the button (Reversi's boardMouseDown ignores anything but
  // the left one); a right button is a follow-up overload.
  const at = (x: number, y: number) => ({ x, y, button: "left" });

  const driver: FormDriver = {
    name: formName,
    lookup: (name) => host.widget(idOf(name)),
    isShown: () => host.shown().includes(formName),
    async click(name) {
      const id = reachable(name);
      await act(`click ${name}`, () => host.click(id));
    },
    async doubleClick(name) {
      const id = reachable(name);
      await act(`doubleClick ${name}`, () => host.fire(id, "DoubleClick"));
    },
    async type(name, text) {
      const id = reachable(name);
      await act(`type into ${name}`, () => host.input(id, text));
    },
    async press(key, modifiers = {}) {
      // The control a driver last touched, when it is on this form; else
      // the form itself ("Form" is this driver's form, not the first one).
      // (A control code made is recorded by id, which is not looked up by
      // name here: it presses on the form.)
      const focused = host.focusedControl();
      const target = (focused !== null && host.controlId(focused, formId)) || "Form";
      const data = { key, ...modifiers };
      await act(`press ${key}`, () => host.fire(target, "KeyDown", data, formName));
      await act(`press ${key}`, () => host.fire(target, "KeyUp", data, formName));
    },
    async select(name, value) {
      const id = reachable(name);
      await act(`select ${name}`, () => {
        host.type(id, "value", value);
        return host.fire(id, "Change");
      });
    },
    async drag(from, to) {
      const a = reachable(from);
      const b = reachable(to);
      await act(`drag ${from}`, () => host.fire(a, "MouseDown", at(1, 1)));
      await act(`drag ${from}`, () => host.fire(b, "MouseMove", at(1, 1)));
      await act(`drag ${from}`, () => host.fire(b, "MouseUp", at(1, 1)));
    },
    async pointer(name, phase, x, y) {
      const id = reachable(name);
      await act(`pointer ${name}`, () => host.fire(id, pointerEvent[phase], at(x, y)));
    },
    async advance(ms) {
      // A timer's block that aborts fails the advance with its message.
      await act(`advance ${ms}`, async () => {
        const before = host.vm.errors().length;
        await host.fakes.clock.advance(ms);
        return host.vm.errors().length > before ? 1 : 0;
      });
    },
    async close() {
      await act(`close ${formName}`, () => host.close(formName));
    },
    async open(form) {
      await act(`open ${form}`, () => host.showForm(form));
      return createFormDriver(host, form);
    },
  };
  return driver;
}
