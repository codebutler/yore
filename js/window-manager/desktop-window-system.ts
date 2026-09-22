import type { Dispose } from "../../sdk/gui/widget-kernel.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type { UiScheduler } from "../../sdk/platform/ui-environment.ts";
import type { WindowClosedSettlement } from "../window-close-events.ts";
import { WINDOW_Z } from "./window-system-constants.ts";

export interface DesktopWindowSystemCallbacks {
  readonly windowsChanged: () => void;
  readonly windowOpened: (win: Window) => void;
  readonly windowClosed: (settlement: WindowClosedSettlement) => void;
}

interface WindowRegistrationRecord {
  readonly window: Window;
  readonly generation: number;
  readonly delays: Set<Dispose>;
  readonly terminalListeners: Set<() => void>;
  active: boolean;
  terminal: boolean;
  detachedSettled: boolean;
}

interface WindowOwnerLink {
  readonly owner: Window;
  readonly childGeneration: number;
  readonly ownerGeneration: number;
}

/** Exact ownership token for one semantic Window registration generation. */
export interface DesktopWindowRegistration {
  readonly window: Window;
  readonly generation: number;
  current(): boolean;
  /** Publish presentation/state changes for this exact live generation. */
  changed(): void;
  /** Terminal roster removal. Stale calls are no-ops. */
  unregister(): void;
  /** Observe terminal removal of this exact registration generation. */
  onTerminal(callback: () => void): Dispose;
  /** A generation-owned delay, canceled by unregister/dispose. */
  delay(milliseconds: number, callback: () => void): Dispose;
  /** Capture before native removal; publish once after mounted disposal. */
  detachedSettlement(): () => void;
  /** Publish a completed hide while this generation remains registered. */
  retainedSettlement(): void;
}

/**
 * Renderer-neutral ownership and activation policy for one desktop generation.
 * Native peers never enter this object: its roster, stacks, groups, owners,
 * delayed work, and settlement lifetimes are keyed exclusively by Window.
 */
export class DesktopWindowSystem {
  readonly #scheduler: UiScheduler;
  readonly #callbacks: DesktopWindowSystemCallbacks;
  readonly #registrations = new Map<Window, WindowRegistrationRecord>();
  readonly #latestGenerations = new WeakMap<Window, number>();
  readonly #owners = new WeakMap<Window, WindowOwnerLink>();
  #activeStack: Window[] = [];
  #selectedInputLead: Window | null = null;
  #activationOperation = 0;
  #generation = 0;
  #nextWindowZ: number = WINDOW_Z.windowBase;
  #nextStickyZ: number = WINDOW_Z.sticky;
  #nextAlwaysOnTopZ: number = WINDOW_Z.alwaysOnTop;
  #disposed = false;

  constructor(scheduler: UiScheduler, callbacks: DesktopWindowSystemCallbacks) {
    this.#scheduler = scheduler;
    this.#callbacks = callbacks;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  register(win: Window): DesktopWindowRegistration {
    this.#assertLive();
    const existing = this.#registrations.get(win);
    if (existing?.active) return this.#token(existing);
    const record: WindowRegistrationRecord = {
      window: win,
      generation: ++this.#generation,
      delays: new Set(),
      terminalListeners: new Set(),
      active: true,
      terminal: false,
      detachedSettled: false,
    };
    this.#registrations.set(win, record);
    this.#latestGenerations.set(win, record.generation);
    this.#activationOperation++;
    const token = this.#token(record);
    try {
      win.setGeometry({ zIndex: this.#nextZ(win) });
    } catch (error) {
      if (this.#registrations.get(win) === record) {
        record.active = false;
        this.#registrations.delete(win);
      }
      throw error;
    }
    if (!this.#current(record)) return token;
    this.#callbacks.windowOpened(win);
    if (this.#current(record)) this.#callbacks.windowsChanged();
    return token;
  }

  registration(win: Window): DesktopWindowRegistration | null {
    const record = this.#registrations.get(win);
    return record?.active ? this.#token(record) : null;
  }

  windows(): readonly Window[] {
    return [...this.#registrations.values()].filter((record) => record.active).map((r) => r.window);
  }

  members(win: Window): readonly Window[] {
    if (!this.#isRegistered(win)) return [];
    const group = win.group();
    return group ? this.windows().filter((candidate) => candidate.group() === group) : [win];
  }

  setOwner(win: Window, owner: Window | null): void {
    if (!this.#isRegistered(win)) return;
    if (owner === null || owner === win || !this.#isRegistered(owner)) {
      this.#owners.delete(win);
      this.#activationOperation++;
      return;
    }
    const seen = new Set<Window>();
    for (let ancestor: Window | null = owner; ancestor; ancestor = this.#ownerFor(ancestor)) {
      if (ancestor === win || seen.has(ancestor)) return;
      seen.add(ancestor);
    }
    if (this.#isRegistered(win) && this.#isRegistered(owner)) {
      this.#owners.set(win, {
        owner,
        childGeneration: this.#registrations.get(win)!.generation,
        ownerGeneration: this.#registrations.get(owner)!.generation,
      });
      this.#activationOperation++;
    }
  }

  bringToFront(win: Window): ReturnType<Window["applyFrameState"]> | null {
    const record = this.#registrations.get(win);
    if (!record?.active) return null;
    const operation = ++this.#activationOperation;
    const ownsOperation = () => this.#current(record) && operation === this.#activationOperation;
    const group = this.members(win);
    if (!ownsOperation()) return null;
    const frames = new Map<Window, ReturnType<Window["frame"]>>();
    for (const member of group) {
      frames.set(member, member.frame());
      if (!ownsOperation()) return null;
    }
    const ordered = group.some((member) => member.usesIndependentStack())
      ? [...group.filter((member) => member !== win), win]
      : this.#shadowOrder(
          group.slice().sort((a, b) => {
            const x = frames.get(a)!;
            const y = frames.get(b)!;
            return x.left + x.top - y.left - y.top;
          }),
          frames,
        );
    const orderedSet = new Set(ordered);
    const raiseUnder = this.#ownerChain(win).filter((owner) => !orderedSet.has(owner));
    const raiseOver = this.#ownedDescendants(win).filter((owned) => !orderedSet.has(owned));
    const deactivated: Array<ReturnType<Window["applyFrameState"]>> = [];
    for (const item of this.windows()) {
      if (!ownsOperation()) return null;
      if (!orderedSet.has(item) && item.frameState().active) {
        if (!ownsOperation()) return null;
        const transition = item.applyFrameState({ active: false });
        if (!transition.current() || !ownsOperation()) return null;
        deactivated.push(transition);
      }
    }
    const activated: Array<{
      item: Window;
      transition: ReturnType<Window["applyFrameState"]>;
    }> = [];
    let windowTransition: ReturnType<Window["applyFrameState"]> | null = null;
    for (const item of [...raiseUnder, ...ordered, ...raiseOver]) {
      if (!ownsOperation() || !this.#isRegistered(item)) return null;
      item.setGeometry({ zIndex: this.#nextZ(item) });
      if (!ownsOperation() || !this.#isRegistered(item)) return null;
      if (orderedSet.has(item)) {
        const transition = item.applyFrameState({ active: true, attention: false });
        if (!transition.current() || !ownsOperation()) return null;
        if (item === win) windowTransition = transition;
        activated.push({ item, transition });
      }
    }
    if (
      !windowTransition?.current() ||
      !ownsOperation() ||
      deactivated.some((transition) => !transition.current()) ||
      activated.some(({ transition }) => !transition.current())
    )
      return null;
    for (const { item } of activated) {
      this.#activeStack = this.#activeStack.filter((member) => member !== item);
      this.#activeStack.push(item);
    }
    this.#syncInputLead(win, ownsOperation);
    if (!windowTransition.current() || !ownsOperation()) return null;
    return {
      state: windowTransition.state,
      revision: windowTransition.revision,
      current: () =>
        windowTransition.current() &&
        ownsOperation() &&
        deactivated.every((transition) => transition.current()) &&
        activated.every(({ transition }) => transition.current()),
    };
  }

  focusPrevious(): void {
    const operation = ++this.#activationOperation;
    const ownsOperation = () => !this.#disposed && operation === this.#activationOperation;
    for (let index = this.#activeStack.length - 1; index >= 0; index--) {
      if (!ownsOperation()) return;
      const candidate = this.#activeStack[index];
      if (
        this.#isRegistered(candidate) &&
        !candidate.frameState().pinned &&
        !candidate.frameState().offDesktop &&
        !candidate.frameState().minimized
      ) {
        if (!ownsOperation()) return;
        this.bringToFront(candidate);
        return;
      }
    }
    const visible: Array<{ window: Window; zIndex: number }> = [];
    for (const candidate of this.windows()) {
      if (!ownsOperation()) return;
      const state = candidate.frameState();
      if (state.pinned || state.offDesktop || state.minimized) continue;
      const zIndex = candidate.authoredGeometry().zIndex ?? 0;
      if (!ownsOperation()) return;
      visible.push({ window: candidate, zIndex });
    }
    visible.sort((a, b) => b.zIndex - a.zIndex);
    if (visible[0] && ownsOperation()) this.bringToFront(visible[0].window);
  }

  removeFromActiveStack(win: Window): void {
    this.#activationOperation++;
    this.#activeStack = this.#activeStack.filter((candidate) => candidate !== win);
    this.#clearInputLead(win);
  }

  activeWindow(): Window | null {
    for (let index = this.#activeStack.length - 1; index >= 0; index--) {
      const candidate = this.#activeStack[index];
      if (!this.#isRegistered(candidate)) continue;
      const state = candidate.frameState();
      if (!state.pinned && !state.minimized) return candidate;
    }
    return null;
  }

  activeGroup(): string | null {
    return this.activeWindow()?.group() ?? null;
  }

  frontmost(app?: string): Window | null {
    for (let index = this.#activeStack.length - 1; index >= 0; index--) {
      const candidate = this.#activeStack[index];
      if (this.#isRegistered(candidate) && (app === undefined || candidate.app() === app))
        return candidate;
    }
    const all = this.windows().filter(
      (candidate) =>
        (app === undefined || candidate.app() === app) && !candidate.frameState().closed,
    );
    return all.find((candidate) => !candidate.frameState().minimized) ?? all.at(-1) ?? null;
  }

  notifyDeactivated(win: Window): void {
    this.#clearInputLead(win);
  }

  deactivateDesktop(): void {
    const operation = ++this.#activationOperation;
    const ownsOperation = () => operation === this.#activationOperation;
    for (const win of this.windows()) {
      if (!ownsOperation() || !this.#isRegistered(win)) return;
      if (!win.frameState().active) continue;
      const transition = win.applyFrameState({ active: false });
      if (!transition.current() || !ownsOperation()) return;
      this.#clearInputLead(win);
      if (!transition.current() || !ownsOperation()) return;
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#activationOperation++;
    const failures: unknown[] = [];
    for (const record of Array.from(this.#registrations.values())) {
      try {
        this.#unregister(record, false);
      } catch (error) {
        failures.push(error);
      }
    }
    if (this.#selectedInputLead) {
      const selected = this.#selectedInputLead;
      this.#selectedInputLead = null;
      try {
        selected.selectInputLead(false);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, "Desktop window system disposal failed");
  }

  #token(record: WindowRegistrationRecord): DesktopWindowRegistration {
    return {
      window: record.window,
      generation: record.generation,
      current: () => this.#current(record),
      changed: () => {
        if (this.#current(record)) this.#callbacks.windowsChanged();
      },
      unregister: () => this.#unregister(record, true),
      onTerminal: (callback) => {
        if (!this.#owned(record)) return () => {};
        record.terminalListeners.add(callback);
        return () => record.terminalListeners.delete(callback);
      },
      delay: (milliseconds, callback) => this.#delay(record, milliseconds, callback),
      detachedSettlement: () => {
        let pending = true;
        return () => {
          if (!pending) return;
          pending = false;
          if (
            this.#disposed ||
            !record.terminal ||
            record.detachedSettled ||
            this.#latestGenerations.get(record.window) !== record.generation ||
            this.#registrations.get(record.window) !== undefined
          )
            return;
          record.detachedSettled = true;
          this.#callbacks.windowClosed({ window: record.window, disposition: "detached" });
        };
      },
      retainedSettlement: () => {
        if (!this.#current(record)) return;
        this.#callbacks.windowClosed({ window: record.window, disposition: "retained" });
      },
    };
  }

  #delay(record: WindowRegistrationRecord, milliseconds: number, callback: () => void): Dispose {
    if (!this.#current(record)) return () => {};
    let cancelNative = () => {};
    let active = true;
    const cancel = () => {
      if (!active) return;
      active = false;
      record.delays.delete(cancel);
      cancelNative();
    };
    cancelNative = this.#scheduler.delay(milliseconds, () => {
      if (!active) return;
      active = false;
      record.delays.delete(cancel);
      if (this.#current(record)) callback();
    });
    if (!this.#current(record)) cancelNative();
    else record.delays.add(cancel);
    return cancel;
  }

  #unregister(record: WindowRegistrationRecord, notify: boolean): void {
    if (!this.#owned(record)) return;
    const failures: unknown[] = [];
    record.active = false;
    record.terminal = true;
    this.#activationOperation++;
    this.#registrations.delete(record.window);
    this.#activeStack = this.#activeStack.filter((candidate) => candidate !== record.window);
    this.#owners.delete(record.window);
    for (const cancel of Array.from(record.delays)) {
      try {
        cancel();
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      this.#clearInputLead(record.window);
    } catch (error) {
      failures.push(error);
    }
    const terminalListeners = Array.from(record.terminalListeners);
    record.terminalListeners.clear();
    for (const listener of terminalListeners) {
      try {
        listener();
      } catch (error) {
        failures.push(error);
      }
    }
    if (notify && !this.#disposed && this.#registrations.get(record.window) === undefined) {
      try {
        this.#callbacks.windowsChanged();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, "Window registration teardown failed");
  }

  #current(record: WindowRegistrationRecord): boolean {
    return !this.#disposed && this.#owned(record);
  }

  #owned(record: WindowRegistrationRecord): boolean {
    return record.active && this.#registrations.get(record.window) === record;
  }

  #isRegistered(win: Window): boolean {
    return this.#registrations.get(win)?.active === true;
  }

  #ownerChain(win: Window): Window[] {
    const chain: Window[] = [];
    const seen = new Set<Window>();
    for (
      let owner = this.#ownerFor(win);
      owner && !seen.has(owner);
      owner = this.#ownerFor(owner)
    ) {
      seen.add(owner);
      if (!this.#isRegistered(owner)) break;
      chain.unshift(owner);
    }
    return chain;
  }

  #ownedDescendants(win: Window): Window[] {
    const out: Window[] = [];
    let frontier = [win];
    while (frontier.length) {
      const next: Window[] = [];
      for (const candidate of this.windows()) {
        if (candidate === win || out.includes(candidate)) continue;
        const owner = this.#ownerFor(candidate);
        if (!owner || !frontier.includes(owner)) continue;
        out.push(candidate);
        next.push(candidate);
      }
      frontier = next;
    }
    return out;
  }

  #ownerFor(win: Window): Window | null {
    const link = this.#owners.get(win);
    if (!link) return null;
    const childRecord = this.#registrations.get(win);
    const ownerRecord = this.#registrations.get(link.owner);
    if (
      !childRecord?.active ||
      !ownerRecord?.active ||
      childRecord.generation !== link.childGeneration ||
      ownerRecord.generation !== link.ownerGeneration
    ) {
      this.#owners.delete(win);
      return null;
    }
    return link.owner;
  }

  #shadowOrder(
    input: Window[],
    frames: ReadonlyMap<Window, ReturnType<Window["frame"]>>,
  ): Window[] {
    if (input.length < 2) return input;
    const indegree = new Map(input.map((win) => [win, 0]));
    const edges = new Map(input.map((win) => [win, [] as Window[]]));
    for (const a of input)
      for (const b of input)
        if (a !== b && this.#shadows(frames.get(a)!, frames.get(b)!)) {
          edges.get(a)!.push(b);
          indegree.set(b, indegree.get(b)! + 1);
        }
    const ready = input.filter((win) => indegree.get(win) === 0);
    const out: Window[] = [];
    while (ready.length) {
      const win = ready.shift()!;
      out.push(win);
      for (const target of edges.get(win)!) {
        const next = indegree.get(target)! - 1;
        indegree.set(target, next);
        if (next === 0) ready.push(target);
      }
    }
    return out.length === input.length ? out : input;
  }

  #shadows(a: ReturnType<Window["frame"]>, b: ReturnType<Window["frame"]>): boolean {
    const slop = 2;
    return (
      (b.left < a.left + a.width + slop &&
        b.left + b.width > a.left + a.width &&
        b.top < a.top + a.height + slop &&
        b.top + b.height > a.top + slop) ||
      (b.left < a.left + a.width + slop &&
        b.left + b.width > a.left + slop &&
        b.top < a.top + a.height + slop &&
        b.top + b.height > a.top + a.height)
    );
  }

  #nextZ(win: Window): number {
    if (win.frameState().pinned) {
      this.#nextStickyZ++;
      if (this.#nextStickyZ >= WINDOW_Z.windowBase) this.#nextStickyZ = WINDOW_Z.sticky + 1;
      return this.#nextStickyZ;
    }
    if (win.isAlwaysOnTop()) {
      this.#nextAlwaysOnTopZ++;
      if (this.#nextAlwaysOnTopZ >= WINDOW_Z.modal)
        this.#nextAlwaysOnTopZ = WINDOW_Z.alwaysOnTop + 1;
      return this.#nextAlwaysOnTopZ;
    }
    this.#nextWindowZ++;
    if (this.#nextWindowZ >= WINDOW_Z.alwaysOnTop) this.#nextWindowZ = WINDOW_Z.windowBase;
    return this.#nextWindowZ;
  }

  #syncInputLead(win: Window, current: () => boolean): void {
    const lead = win.group()
      ? (this.members(win).find((candidate) => candidate.isGroupLead()) ?? win)
      : win;
    if (!current()) return;
    if (this.#selectedInputLead === lead) return;
    const previous = this.#selectedInputLead;
    previous?.selectInputLead(false);
    if (!current()) return;
    this.#selectedInputLead = lead;
    lead.selectInputLead(true);
    if (!current() && this.#selectedInputLead === lead) this.#selectedInputLead = null;
  }

  #clearInputLead(win: Window): void {
    if (this.#selectedInputLead !== win) return;
    this.#selectedInputLead = null;
    win.selectInputLead(false);
  }

  #assertLive(): void {
    if (this.#disposed) throw new Error("Desktop window system is disposed");
  }
}
