import { defined } from "../invariants.ts";
import { promiseFrom } from "../../std/promise.ts";
// One project's execution resources. The desktop and the test driver supply
// their environment and services; neither owns another VM or form lifetime.

import type { Widget, Window } from "../../gui/toolkit.ts";
import { after } from "../../std/timers.ts";
import { establishWindowLifetime } from "../../gui/internal/window-lifetime.ts";
import { windowSystem } from "../../gui/internal/window-system.ts";
import type { UiEnvironment } from "../../platform/ui-environment.ts";
import {
  abandonAsks,
  ask,
  makeProgram,
  type AskKind,
  type ProgramSpec,
} from "../../system/program/internal/program.ts";
import type { JsonValue } from "../../std/json-value.ts";
import type { HostBindings, SubscribedBlock } from "../bindings/dispatch.ts";
import type { Caller } from "../bindings/define.ts";
import { wrapWidget, wrapWindow } from "../generated/gui/toolkit/host.ts";
import { controlOwner } from "./control-owner.ts";
import { docFormId } from "./form-copies.ts";
import type { InterpretOptions, VMOptions, WrenValueResult, WrenVM } from "../types.ts";
import { createAskLedger } from "./ask-ledger.ts";
import type { PreparedProgram } from "./program-source.ts";
import type { WrenErrorRecord } from "../diagnostics.ts";
import { errorReports, fiberEnding, type ErrorReport } from "./run-bridge.ts";
import { programErrorText, wrenString } from "./prelude.ts";

export interface ProgramExecution {
  readonly rc: number;
  readonly reports: ErrorReport[];
  readonly failedBlock: number | null;
}

type VMHosts = NonNullable<VMOptions["hosts"]>;
type BlockSettlement = Parameters<NonNullable<VMHosts["onBlockSettled"]>>[0];
type SessionHosts = Omit<VMHosts, "caller" | "blockCaller" | "onBlockSettled"> & {
  readonly onBlockSettled?: (
    settled: BlockSettlement & { readonly reports: ErrorReport[] },
  ) => void;
};

export type BootstrapStage = "compile" | "answers" | "construction";
export interface ProgramBootstrapOptions {
  readonly answers?: boolean;
  readonly documents?: boolean;
  readonly pulsing?: boolean;
  readonly placeKey?: string;
  readonly options?: (library: boolean) => InterpretOptions | undefined;
  readonly executed?: (stage: BootstrapStage, result: ProgramExecution) => void;
}

/** A borrowed VM: only the session may dispose its execution resources. */
export type SessionVM = Omit<WrenVM, "dispose" | "interpret">;

export interface SessionForm {
  readonly id: string;
  readonly host: Window;
  /** Ends after Unload, independently of the window that showed this one. */
  readonly signal: AbortSignal;
}

interface OwnedForm extends SessionForm {
  readonly life: AbortController;
}

export interface ProgramSessionOptions {
  readonly environment: UiEnvironment;
  readonly program: Omit<ProgramSpec, "end" | "ask" | "trusted" | "shipped">;
  /** The program ships with the desktop (a bundled `.wap` in /Apps, read
   *  from a file the user cannot change): the desktop's own, never asked
   *  before it acts as the user. Every other Wren program is asked. */
  readonly shipped?: boolean;
  /** Optional admission for both verbs and exports, including service asks.
   *  An adapter may wait/reject (the desktop waits for startup); it cannot
   *  fire or answer the request. Without a gate, delivery stays synchronous. */
  readonly beforeAsk?: (kind: AskKind, name: string) => void | Promise<void>;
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
  readonly #records: { readonly record: WrenErrorRecord; readonly run: number | null }[] = [];
  #bindings: HostBindings | null = null;
  #vm: WrenVM | null = null;
  #opening: Promise<WrenVM> | null = null;
  #openingBusy = false;
  #pendingExecutions = 0;
  #pendingStarts = 0;
  #executing: Promise<unknown> = Promise.resolve();
  #disposing: Promise<void> | null = null;
  readonly asks = createAskLedger(() => this.#bindings?.lastFired() ?? null);

  constructor(options: ProgramSessionOptions) {
    this.environment = options.environment;
    this.#options = options;
    this.program = makeProgram({
      ...options.program,
      // A Wren program is never the desktop's own TypeScript, whatever its
      // adapter passed. It is asked before it acts as the user
      // (checkProgramMay) unless it ships with the desktop: a bundled app
      // is the desktop's own, like a native one.
      trusted: false,
      shipped: options.shipped === true,
      // Services (including a document's Export menu) ask through the same
      // ledger as external callers. An adapter cannot omit this tracking.
      ask: (kind, name, value) => this.ask(kind, name, value),
      // Let the host call return before ending its VM, as the desktop run
      // always has. The observer cannot replace or suppress termination.
      end: () =>
        void after(
          0,
          () => {
            void this.dispose().catch((error: unknown) => {
              console.warn("[wren-run] teardown failed:", error);
            });
          },
          { signal: this.signal },
        ),
    });
  }

  get signal(): AbortSignal {
    return this.#life.signal;
  }

  /** Execution activity, including work queued but not yet entered. A
   *  bootstrap/start stays busy between its interprets; callbacks executing
   *  inside or outside those interprets remain the bindings' responsibility. */
  get busy(): boolean {
    return (
      this.#openingBusy ||
      this.#pendingExecutions > 0 ||
      this.#pendingStarts > 0 ||
      this.#bindings?.blocksBusy() === true
    );
  }

  // Read after async acquisition; the signal may have changed while awaiting.
  #isEnded(): boolean {
    return this.signal.aborted;
  }

  /** Fire and track one request. External adapters retain their startup
   *  admission checks; the session owns attribution to its exact delivery. */
  ask(kind: AskKind, name: string, value: JsonValue): Promise<JsonValue> {
    if (this.signal.aborted) return Promise.reject(new Error("The app has ended."));
    const fire = () =>
      this.signal.aborted
        ? Promise.reject(new Error("The app has ended."))
        : this.asks.track(() => ask(this.program, kind, name, value));
    let admitted: void | Promise<void>;
    try {
      admitted = this.#options.beforeAsk?.(kind, name);
    } catch (error) {
      return promiseFrom(() => {
        throw error;
      });
    }
    if (!admitted) return fire();
    let ended!: () => void;
    const ending = new Promise<never>((_, reject) => {
      ended = () => {
        reject(new Error("The app has ended."));
      };
      this.signal.addEventListener("abort", ended, { once: true });
      if (this.signal.aborted) ended();
    });
    return Promise.race([admitted, ending])
      .then(fire)
      .finally(() => {
        this.signal.removeEventListener("abort", ended);
      });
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

  adopt(id: string, host: Window): SessionForm {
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
    const release = () => {
      this.#release(form);
    };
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
      if (form.host === widget) return { form, object: "Window" };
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

  /** Consume reports exactly once, either when an interpret returns or when
   *  an independently delivered callback settles. Keep the native context and
   *  post metadata until the shared attribution code has read it. */
  #takeReports(library: boolean, run: number | null): ErrorReport[] {
    const records: WrenErrorRecord[] = [];
    for (let i = 0; i < this.#records.length; ) {
      const entry = defined(this.#records[i], "report entry");
      if (entry.run === run) {
        records.push(entry.record);
        this.#records.splice(i, 1);
      } else i++;
    }
    return errorReports(records, library);
  }

  execute(source: string, options?: InterpretOptions): Promise<ProgramExecution> {
    this.#pendingExecutions++;
    // The VM serializes execution, but can start its next queued interpret
    // before the previous caller's Promise continuation collects reports.
    // Keep that collection inside our queue boundary. Early callbacks still
    // run through the bindings while a call is parked; they are not queued
    // behind the host call they must answer.
    const run = this.#executing
      .then(async () => {
        const vm = this.#vm;
        if (!vm || this.signal.aborted) throw new Error("The program has ended.");
        const rc = await vm.interpret(source, options);
        return {
          rc,
          reports: this.#takeReports(options?.library === true, null),
          failedBlock: rc === 2 ? (this.#bindings?.runningBlocks().at(-1) ?? null) : null,
        };
      })
      .finally(() => {
        this.#pendingExecutions--;
      });
    this.#executing = run.catch(() => {});
    return run;
  }

  /** A value evaluation (a Watch), queued behind every execution asked for
   *  before it, so it reads the state those leave. The VM orders only what
   *  has reached it: a watch sent straight to the VM could run ahead of an
   *  execution still waiting here (a relaunch's raise right after an
   *  Immediate line) and read the state from before it. */
  evaluateValue(expression: string): Promise<WrenValueResult> {
    this.#pendingExecutions++;
    const run = this.#executing
      .then(async () => {
        const vm = this.#vm;
        if (!vm || this.signal.aborted) throw new Error("The program has ended.");
        return vm.evaluateValue(expression);
      })
      .finally(() => {
        this.#pendingExecutions--;
      });
    this.#executing = run.catch(() => {});
    return run;
  }

  /** Compile and register the program in the shipped order. Adapters observe
   *  each result; they cannot replace the interpreter or advance past failure. */
  async bootstrap(
    prepared: PreparedProgram,
    options: ProgramBootstrapOptions = {},
  ): Promise<{ stage: BootstrapStage; result: ProgramExecution }> {
    this.#pendingStarts++;
    try {
      const stages: {
        stage: BootstrapStage;
        source: string;
        library: boolean;
      }[] = [{ stage: "compile", source: prepared.source.source, library: false }];
      if (options.answers !== false && prepared.answers)
        stages.push({
          stage: "answers",
          source: prepared.answers,
          library: true,
        });
      const pulses = options.pulsing ? "\nWrenchBind_.pulsing_ = true" : "";
      const place =
        options.placeKey === undefined
          ? ""
          : `\nWrenchWindows_.place_ = ${wrenString(options.placeKey)}`;
      const documents =
        options.documents !== false && prepared.documents ? `\n${prepared.documents}` : "";
      stages.push({
        stage: "construction",
        source: prepared.boot + pulses + place + documents,
        library: true,
      });
      let completed!: { stage: BootstrapStage; result: ProgramExecution };
      for (const { stage, source, library } of stages) {
        const result = await this.execute(source, {
          ...options.options?.(library),
          library,
        });
        completed = { stage, result };
        options.executed?.(stage, result);
        if (result.rc !== 0 || this.signal.aborted) break;
      }
      return completed;
    } finally {
      this.#pendingStarts--;
    }
  }

  /** Start the prepared application, named form or preview. A launcher opens
   *  its requested documents after returning; a document startup does so in
   *  its primary step. Both hosts use the same ordering and End boundary. */
  async start(
    prepared: PreparedProgram,
    options: () => InterpretOptions | undefined = () => undefined,
  ): Promise<{ primary: ProgramExecution; followup?: ProgramExecution }> {
    this.#pendingStarts++;
    try {
      const primary = await this.execute(prepared.startup.source, { ...options(), library: true });
      if (!prepared.startup.followup || this.signal.aborted) return { primary };
      const followup = await this.execute(prepared.startup.followup, {
        ...options(),
        library: true,
      });
      return { primary, followup };
    } finally {
      this.#pendingStarts--;
    }
  }

  /** Acquire the one program VM. Services and observers are injected; the
   *  session supplies its own caller, control protocol and lifetime. */
  open(
    prepared: PreparedProgram,
    options: Omit<
      VMOptions,
      "stdlib" | "modules" | "library" | "program" | "methods" | "binMethods" | "hosts"
    > & {
      readonly hosts?: SessionHosts;
    },
  ): Promise<SessionVM> {
    if (this.signal.aborted) return Promise.reject(new Error("The program has ended."));
    if (this.#opening) throw new Error("The program VM has already been started.");
    this.#openingBusy = true;
    this.#opening = (async () => {
      const { createVM } = await import("../index.ts");
      if (this.signal.aborted) throw new Error("The program has ended.");
      const created = await createVM({
        ...options,
        onError: (type, module, line, message, post, context) => {
          // A block delivered early runs inside a parked outer interpret.
          // Capture its delivery identity before FAILED unwinds that stack;
          // the native Fn context remains the report's attribution identity.
          this.#records.push({
            run: this.#bindings?.currentDelivery()?.run ?? null,
            record: {
              type,
              module,
              line,
              message,
              ...(post ? { post: true } : {}),
              ...(context ? { context } : {}),
            },
          });
          options.onError?.(type, module, line, message, post, context);
        },
        stdlib: true,
        modules: prepared.resolved.modules,
        library: prepared.prelude,
        methods: {
          "wrench.window": (arg: string) => {
            const [ref, id] = JSON.parse(arg) as [unknown, string];
            if (!prepared.forms.some((form) => form.id === docFormId(id)))
              throw new Error("That window is not in the running project.");
            const host = wrapWindow.unwrap(
              defined(this.#bindings, "active program bindings").resolve(ref) as Parameters<
                typeof wrapWindow.unwrap
              >[0],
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
            const reports = settled.run === null ? [] : this.#takeReports(true, settled.run);
            // A successful early handler may arrange a later answer. A failed
            // invocation rejects only the ask fired into that exact run.
            if (
              settled.kind === "fire" &&
              settled.run !== null &&
              (!settled.early || settled.failed !== null)
            ) {
              const ending = fiberEnding(reports).ending;
              this.asks.settled(
                settled.run,
                settled.failed === settled.id
                  ? programErrorText(ending?.message ?? "The app failed.")
                  : null,
              );
            }
            try {
              options.hosts?.onBlockSettled?.({ ...settled, reports });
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
      if (this.#isEnded()) {
        await created.dispose();
        throw new Error("The program has ended.");
      }
      this.#vm = created;
      return created;
    })().finally(() => {
      this.#openingBusy = false;
    });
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
        this.#records.length = 0;
      }
      if (failures.length) throw new AggregateError(failures, "Program teardown failed.");
    })().then(resolveDone, rejectDone);
    return this.#disposing;
  }
}
