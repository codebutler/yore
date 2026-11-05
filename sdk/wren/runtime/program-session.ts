// One project's execution resources. The desktop and the test driver supply
// their environment and services; neither owns another VM or form lifetime.

import type { Widget } from "../../gui/toolkit.ts";
import { after } from "../../std/timers.ts";
import type { Form } from "../../gui/form.ts";
import { establishWindowLifetime } from "../../gui/internal/window-lifetime.ts";
import { windowSystem } from "../../gui/internal/window-system.ts";
import type { UiEnvironment } from "../../platform/ui-environment.ts";
import {
  abandonAsks,
  makeProgram,
  type ProgramSpec,
} from "../../system/program/internal/program.ts";
import type { HostBindings, SubscribedBlock } from "../bindings/dispatch.ts";
import type { Caller } from "../bindings/define.ts";
import { wrapWidget } from "../generated/gui/toolkit/host.ts";
import { wrapForm } from "../generated/gui/form/host.ts";
import { controlOwner } from "./control-owner.ts";
import { docFormId } from "./form-copies.ts";
import type { VMOptions, WrenVM } from "../types.ts";
import { createAskLedger } from "./ask-ledger.ts";
import type { PreparedProgram } from "./program-source.ts";

/** A borrowed VM: only the session may dispose its execution resources. */
export type SessionVM = Omit<WrenVM, "dispose">;

export interface SessionForm {
  readonly id: string;
  readonly host: Form;
  /** Ends after Unload, independently of the form that showed this one. */
  readonly signal: AbortSignal;
}

interface OwnedForm extends SessionForm {
  readonly life: AbortController;
}

export interface ProgramSessionOptions {
  readonly environment: UiEnvironment;
  readonly program: Omit<ProgramSpec, "end">;
  /** Observers of session-owned transitions, never alternative owners. */
  readonly ending?: () => void;
  /** Release adapter resources after lifetimes end, while its drawing
   *  worker still exists. Failure cannot prevent VM disposal. */
  readonly cleanup?: () => void;
  readonly adopted?: (form: SessionForm) => void;
  readonly blockAdopted?: (
    id: number,
    form: SessionForm | null,
    object: string | null,
    event?: string,
  ) => void;
  readonly bindingPushed?: (form: string, control: string, key: string) => void;
  readonly bindingFailed?: (form: string, label: string, message?: string) => void;
  /** Notification after a form's lifetime ends; cannot delay its release. */
  readonly released?: (form: SessionForm) => void;
}

/** Source preparation and desktop presentation are outside the session. The
 *  session keeps every acquired VM, even one that arrives after End, and
 *  every adopted form, including one that was loaded but never presented. */
export class ProgramSession {
  readonly environment: UiEnvironment;
  readonly program;
  readonly #life = new AbortController();
  readonly #forms = new Map<string, OwnedForm>();
  readonly #options: ProgramSessionOptions;
  readonly #blockOwners = new Map<number, string | null>();
  #bindings: HostBindings | null = null;
  #vm: WrenVM | null = null;
  #opening: Promise<WrenVM> | null = null;
  #disposing: Promise<void> | null = null;
  readonly asks = createAskLedger(() => this.#bindings?.lastFired() ?? null);

  constructor(options: ProgramSessionOptions) {
    this.environment = options.environment;
    this.#options = options;
    this.program = makeProgram({
      ...options.program,
      // Let the host call return before ending its VM, as the desktop run
      // always has. The observer cannot replace or suppress termination.
      end: () =>
        void after(
          0,
          () => {
            void this.dispose().catch((error: unknown) =>
              console.warn("[wren-run] teardown failed:", error),
            );
          },
          { signal: this.signal },
        ),
    });
  }

  get signal(): AbortSignal {
    return this.#life.signal;
  }

  get bindings(): HostBindings | null {
    return this.#bindings;
  }

  get vm(): SessionVM | null {
    return this.#vm;
  }

  form(id: string): SessionForm | null {
    return this.#forms.get(id) ?? null;
  }

  forms(): readonly SessionForm[] {
    return [...this.#forms.values()];
  }

  adopt(id: string, host: Form): SessionForm {
    if (this.signal.aborted) throw new Error("The program has ended.");
    const existing = this.#forms.get(id);
    if (existing) {
      if (existing.host === host) return existing;
      throw new Error("That form is already in the running program.");
    }
    const life = new AbortController();
    const form: OwnedForm = { id, host, life, signal: life.signal };
    establishWindowLifetime(host, life.signal);
    this.#forms.set(id, form);
    // Leave follows the awaited Unload. Forced disposal also waits for the
    // Form's close before releasing its callbacks, as in the run host.
    const release = () => this.#release(form);
    windowSystem(host).onLeave(release);
    host.own(() => {
      void host
        .close()
        .catch(() => {})
        .finally(release);
    });
    this.#options.adopted?.(form);
    return form;
  }

  #release(form: OwnedForm): void {
    if (form.signal.aborted) return;
    form.life.abort();
    if (this.#forms.get(form.id) === form) this.#forms.delete(form.id);
    this.#options.released?.(form);
  }

  currentForm(): SessionForm | null {
    const block = this.#bindings?.callingBlock() ?? null;
    return block === null ? null : this.blockForm(block);
  }

  /** null is a program-owned block; undefined is an unknown/released one. */
  blockOwner(id: number): string | null | undefined {
    return this.#blockOwners.get(id);
  }

  hasBlock(id: number): boolean {
    return this.#blockOwners.has(id);
  }

  blockForm(id: number): SessionForm | null {
    const owner = this.#blockOwners.get(id);
    return owner === null || owner === undefined ? null : this.form(owner);
  }

  #instanceOwner(instance: object): { form: SessionForm; object: string } | null {
    let widget: Widget;
    try {
      widget = wrapWidget.unwrap(instance as Parameters<typeof wrapWidget.unwrap>[0]);
    } catch {
      return null;
    }
    for (const form of this.#forms.values())
      if (form.host === widget) return { form, object: "Form" };
    const owner = controlOwner(widget.getControlId());
    const form = owner ? this.form(owner.formId) : null;
    return form && owner ? { form, object: owner.designId } : null;
  }

  #callerOf(form: SessionForm | null): Caller {
    return {
      get window() {
        return form && windowSystem(form.host).onDesktop() ? form.host : null;
      },
      signal: form?.signal ?? this.signal,
      program: this.program,
      environment: this.environment,
    };
  }

  #adoptBlock(id: number, subscribed?: SubscribedBlock, owner?: object): Caller | undefined {
    const instance = subscribed?.instance ?? owner;
    const on = instance ? this.#instanceOwner(instance) : null;
    const form = on?.form ?? this.currentForm();
    this.#blockOwners.set(id, form?.id ?? null);
    this.#options.blockAdopted?.(id, form, on?.object ?? null, subscribed?.event);
    return form ? this.#callerOf(form) : undefined;
  }

  /** Acquire the one program VM. Services and observers are injected; the
   *  session supplies its own caller, control protocol and lifetime. */
  open(
    prepared: PreparedProgram,
    options: Omit<
      VMOptions,
      "stdlib" | "modules" | "library" | "program" | "methods" | "binMethods" | "hosts"
    > & {
      readonly hosts?: Omit<NonNullable<VMOptions["hosts"]>, "caller" | "blockCaller">;
    },
  ): Promise<SessionVM> {
    if (this.signal.aborted) return Promise.reject(new Error("The program has ended."));
    if (this.#opening) throw new Error("The program VM has already been started.");
    this.#opening = (async () => {
      const { createVM } = await import("../index.ts");
      if (this.signal.aborted) throw new Error("The program has ended.");
      const created = await createVM({
        ...options,
        stdlib: true,
        modules: prepared.resolved.modules,
        library: prepared.prelude,
        methods: {
          "wrench.form": (arg: string) => {
            const [ref, id] = JSON.parse(arg) as [unknown, string];
            if (!prepared.forms.some((form) => form.id === docFormId(id)))
              throw new Error("That form is not in the running project.");
            const host = wrapForm.unwrap(
              this.#bindings!.resolve(ref) as Parameters<typeof wrapForm.unwrap>[0],
            );
            this.adopt(id, host);
            return "null";
          },
          "wrench.bindingPushed": (arg: string) => {
            const [id, control, key] = JSON.parse(arg) as [string, string, string];
            this.#options.bindingPushed?.(docFormId(id), control, key);
            return "null";
          },
          "wrench.bindingFailed": (arg: string) => {
            const [id, label, message] = JSON.parse(arg) as [string, string, string?];
            this.#options.bindingFailed?.(docFormId(id), label, message);
            return "null";
          },
        },
        hosts: {
          bindings: [],
          ...options.hosts,
          caller: () => ({
            ...this.#callerOf(this.currentForm()),
            // Calls outside an adopted callback keep the program lifetime;
            // adopting a callback captures its form's lifetime instead.
            signal: this.signal,
          }),
          blockCaller: (id, subscribed, owner) => this.#adoptBlock(id, subscribed, owner),
          onBlockSettled: (settled) => {
            try {
              options.hosts?.onBlockSettled?.(settled);
            } finally {
              if (settled.kind === "release") this.#blockOwners.delete(settled.id);
            }
          },
          onBindings: (bindings) => {
            this.#bindings = bindings;
            options.hosts?.onBindings?.(bindings);
          },
        },
      });
      if (this.signal.aborted) {
        await created.dispose();
        throw new Error("The program has ended.");
      }
      this.#vm = created;
      return created;
    })();
    return this.#opening;
  }

  /** End synchronously; completion waits for the acquired (or still arriving)
   *  VM to exit. The caller's environment remains its caller's to dispose. */
  dispose(): Promise<void> {
    if (this.#disposing) return this.#disposing;
    let resolveDone!: () => void;
    let rejectDone!: (error: unknown) => void;
    this.#disposing = new Promise<void>((resolve, reject) => {
      resolveDone = resolve;
      rejectDone = reject;
    });
    // Publish the ending before abort listeners run: one may ask End again.
    const failures: unknown[] = [];
    try {
      this.#options.ending?.();
    } catch (error) {
      failures.push(error);
    }
    this.#life.abort();
    for (const form of this.#forms.values()) {
      try {
        this.#release(form);
      } catch (error) {
        failures.push(error);
      } finally {
        try {
          if (form.host.lifecycle !== "mounted") form.host.dispose();
        } catch (error) {
          failures.push(error);
        }
      }
    }
    abandonAsks(this.program, () => new Error("The app has ended."));
    try {
      this.#options.cleanup?.();
    } catch (error) {
      failures.push(error);
    }
    const vm = this.#vm;
    this.#vm = null;
    void (async () => {
      try {
        if (vm) await vm.dispose();
        else await this.#opening?.catch(() => {});
      } catch (error) {
        failures.push(error);
      } finally {
        this.#bindings = null;
        this.#blockOwners.clear();
      }
      if (failures.length) throw new AggregateError(failures, "Program teardown failed.");
    })().then(resolveDone, rejectDone);
    return this.#disposing;
  }
}
