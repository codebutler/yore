import { noteWindowLeaving } from "./window-departures.ts";
import type { Dispose } from "../../../gui/widget-kernel.ts";
import type { Window } from "../../../gui/toolkit.ts";
import type { UiScheduler } from "../../../platform/ui-environment.ts";
import { storageHost } from "../../../platform/storage-host.ts";
import type { WindowClosedSettlement } from "./window-close-events.ts";
import {
  getWindowCloseAction,
  getWindowClosePrompt,
  isWindowUserClosed,
  setWindowUserClosed,
} from "./window-policy-state.ts";
import { WINDOW_Z } from "./window-system-constants.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";

function stackDebug(message: string, data: () => object): void {
  try {
    if (storageHost().local.get("yore.window.stackDebug") === "1")
      console.debug("[window-stack]", message, JSON.stringify(data()));
  } catch {
    // Tests and early boot can raise windows before a storage host is bound.
  }
}

export interface DesktopWindowSystemCallbacks {
  readonly windowsChanged: () => void;
  readonly windowOpened: (win: Window) => void;
  /** Accepted close notification, after semantic cancellation and while the
   * exact mounted identity is still current. */
  readonly windowClosing: (win: Window) => void;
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
  /** A tool window (a dock panel's float): part of its owner, as a sheet
   *  is, so it shares its owner's active look. */
  readonly tool: boolean;
}

/** Exact ownership token for one semantic Window registration generation. */
export interface DesktopWindowRegistration {
  readonly window: Window;
  readonly generation: number;
  current(): boolean;
  /** Publish presentation/state changes for this exact live generation. */
  changed(): void;
  /** Terminal roster removal. Stale calls are no-ops. */
  unregister(this: void): void;
  /** Observe terminal removal of this exact registration generation. */
  onTerminal(callback: () => void): Dispose;
  /** A generation-owned delay, canceled by unregister/dispose. */
  delay(milliseconds: number, callback: () => void): Dispose;
  /** Capture before native removal; publish once after mounted disposal. */
  detachedSettlement(): () => void;
  /** Publish a completed hide while this generation remains registered. */
  retainedSettlement(): void;
}

export interface DesktopWindowCloseOperation {
  readonly windows: readonly Window[];
  /** True while every captured lifetime is current or its exact terminal generation. */
  current(): boolean;
  /** Publish one detached settlement after every captured mount is disposed. */
  settle(): boolean;
}

export interface DesktopWindowCloseAuthorization {
  readonly window: Window;
  /** The exact registration is still the one that accepted this close. */
  current(): boolean;
}

export type DesktopWindowCloseDecision =
  | { readonly kind: "handled" }
  | { readonly kind: "detach"; readonly operation: DesktopWindowCloseOperation };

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
  readonly #hideDelays = new WeakMap<Window, Dispose>();
  #activeStack: Window[] = [];
  #selectedInputLead: Window | null = null;
  #activationOperation = 0;
  #generation = 0;
  #nextWindowZ: number = WINDOW_Z.windowBase;
  #nextStickyZ: number = WINDOW_Z.sticky;
  #nextAlwaysOnTopZ: number = WINDOW_Z.alwaysOnTop;
  #frontQuestion: Window | null = null;
  #disposed = false;
  #presentationRevision = 0;
  get presentationRevision(): number {
    return this.#presentationRevision;
  }
  readonly #transients: Array<{ win: Window; parent: Window | null; current(): boolean }> = [];
  readonly #departingTransients = new Set<Window>();

  /** Accepted transient lifetimes, independent of how either host paints them. */
  modalityState(): {
    readonly modalOpen: boolean;
    readonly sheetOpen: boolean;
    readonly modalPolicyCount: number;
    readonly sheetPolicyCount: number;
  } {
    let modalPolicyCount = 0;
    let sheetPolicyCount = 0;
    for (const transient of this.#transients) {
      if (!transient.current()) continue;
      if (transient.parent) sheetPolicyCount++;
      else modalPolicyCount++;
    }
    return {
      modalOpen: modalPolicyCount > 0,
      sheetOpen: sheetPolicyCount > 0,
      modalPolicyCount,
      sheetPolicyCount,
    };
  }

  constructor(
    scheduler: UiScheduler,
    callbacks: DesktopWindowSystemCallbacks,
    readonly showHideMilliseconds = 500,
  ) {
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
    const group = windowSystem(win).group();
    return group
      ? this.windows().filter((candidate) => windowSystem(candidate).group() === group)
      : [win];
  }

  /** The window `win` is owned by (`setOwner`), or null. */
  ownerOf(win: Window): Window | null {
    return this.#ownerFor(win);
  }

  /** The window `win` is a tool window of (a dock panel's float, owned with
   *  `setOwner(…, { tool: true })`), or null. */
  toolOwnerOf(win: Window): Window | null {
    const owner = this.#ownerFor(win);
    return owner && this.#owners.get(win)?.tool ? owner : null;
  }

  /** Makes `owner` own `win` (it stays above it, closes and hides with
   *  it). A `tool` window (a dock panel's float) shares its owner's active
   *  look: raising or pressing it leaves the owner painted active, and it
   *  is active exactly while the owner is. */
  setOwner(win: Window, owner: Window | null, options: { readonly tool?: boolean } = {}): void {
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
    const childRecord = this.#registrations.get(win);
    const ownerRecord = this.#registrations.get(owner);
    if (childRecord?.active && ownerRecord?.active) {
      const tool = options.tool === true;
      this.#owners.set(win, {
        owner,
        childGeneration: childRecord.generation,
        ownerGeneration: ownerRecord.generation,
        tool,
      });
      this.#activationOperation++;
      // A tool window takes its owner's look from the start.
      const active = windowSystem(owner).frameState().active;
      if (tool && windowSystem(win).frameState().active !== active)
        windowSystem(win).applyFrameState({ active, ...(active ? { attention: false } : {}) });
    }
  }

  /** One exact modal/sheet admission. The parent retains its application identity. */
  presentTransient(win: Window, parent: Window | null): Dispose {
    const registration = this.registration(win);
    if (!registration?.current()) throw new Error("Transient window is not registered");
    const parentRegistration = parent ? this.registration(parent) : null;
    if (parent && !parentRegistration?.current()) throw new Error("Sheet parent is not registered");
    if (parent === win) throw new Error("A sheet cannot own itself");
    const record = {
      win,
      parent,
      current: () =>
        registration.current() && (!parentRegistration || parentRegistration.current()),
    };
    const previous = this.#selectedInputLead;
    const previousRegistration = previous ? this.registration(previous) : null;
    this.#transients.push(record);
    this.#presentationRevision++;
    const releaseTitleBlock = parent
      ? windowSystem(parent).blockTitlePress(() => record.current())
      : () => {};
    let active = true;
    const release = () => {
      if (!active) return;
      active = false;
      releaseTitleBlock();
      const index = this.#transients.indexOf(record);
      if (index >= 0) {
        this.#transients.splice(index, 1);
        this.#presentationRevision++;
      }
      this.#activationOperation++;
      if (registration.current()) this.#clearInputLead(win);
      if (previous && previousRegistration?.current() && previous._presentationAlive())
        this.#syncInputLead(previous, previousRegistration.current.bind(previousRegistration));
      else this.focusPrevious();
      if (index >= 0) this.#callbacks.windowsChanged();
    };
    try {
      if (parent) this.setOwner(win, parent);
      win.setGeometry({ zIndex: this.#nextZ(win) });
      // A sheet shares its parent's activation; a screen modal is active
      // while it is up, since it holds the keys (see #raiseWindow). The
      // renderers draw no focus look in an inactive window.
      const active = parent ? windowSystem(parent).frameState().active : true;
      if (windowSystem(win).frameState().active !== active)
        windowSystem(win).applyFrameState({ active, ...(active ? { attention: false } : {}) });
      this.#activationOperation++;
      this.#syncInputLead(win, record.current);
      this.#callbacks.windowsChanged();
      return release;
    } catch (error) {
      try {
        release();
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], "Transient input rollback failed");
      }
      throw error;
    }
  }

  /** A departing transient stays mounted for animation but no longer admits input. */
  suspendTransientInput(win: Window): Dispose {
    this.#departingTransients.add(win);
    this.#presentationRevision++;
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      if (this.#disposed) return;
      this.#departingTransients.delete(win);
      this.#presentationRevision++;
    };
  }

  /** Whether `win` is a transient that is leaving (`suspendTransientInput`). */
  isTransientLeaving(win: Window): boolean {
    return this.#departingTransients.has(win);
  }

  inputWindow(win: Window): Window {
    const modal = this.#transients
      .slice()
      .reverse()
      .find((item) => item.parent === null && item.current());
    let target = modal?.win ?? win;
    const seen = new Set<Window>();
    while (!seen.has(target)) {
      seen.add(target);
      const sheet = this.#transients
        .slice()
        .reverse()
        .find((item) => item.parent === target && item.current());
      if (!sheet) break;
      target = sheet.win;
    }
    return target;
  }

  acceptsWindowInput(win: Window): boolean {
    return !this.#departingTransients.has(win) && this.inputWindow(win) === win;
  }

  /** A sheet owns keys and body input, but its owner's exposed frame may
   * still be pressed to raise and move the whole owned stack. */
  acceptsWindowPointer(win: Window): boolean {
    if (this.#departingTransients.has(win)) return false;
    const admitted = this.inputWindow(win);
    return admitted === win || this.#isSheetAncestor(win, admitted);
  }

  #isSheetAncestor(ancestor: Window, descendant: Window): boolean {
    const seen = new Set<Window>();
    for (let current = descendant; !seen.has(current); ) {
      seen.add(current);
      const sheet = this.#transients.find((item) => item.win === current && item.current());
      if (!sheet?.parent) return false;
      if (sheet.parent === ancestor) return true;
      current = sheet.parent;
    }
    return false;
  }

  bringToFront(win: Window): ReturnType<Window["applyFrameState"]> | null {
    const admitted = this.inputWindow(win);
    const transient = this.#transients.find((item) => item.win === admitted);
    if (transient) {
      const raised = transient.parent ? this.#raiseWindow(transient.parent) : null;
      this.#syncInputLead(admitted, () => this.#isRegistered(admitted));
      if (admitted === win) return windowSystem(win).captureFrameTransition();
      return this.#isSheetAncestor(win, admitted) ? raised : null;
    }
    return this.#raiseWindow(win);
  }

  /** Activate one admitted pointer press and remember whether it changed the
   * key-receiving member. The renderer later reports the click for this pointer. */
  activateFromPress(win: Window, pointerId: number): ReturnType<Window["applyFrameState"]> | null {
    const activated = this.#selectedInputLead !== win;
    const receipt = this.bringToFront(win);
    if (receipt?.current()) windowSystem(win).notePointerActivation(pointerId, activated);
    return receipt;
  }

  #raiseWindow(win: Window): ReturnType<Window["applyFrameState"]> | null {
    const record = this.#registrations.get(win);
    // A closing window is on its way out: raising it, as the OS giving it the
    // keyboard back asks, would keep it for good. Showing it again clears
    // `closed` before it is raised.
    if (!record?.active || windowSystem(win).frameState().closed) return null;
    const operation = ++this.#activationOperation;
    const ownsOperation = () => this.#current(record) && operation === this.#activationOperation;
    const group = this.members(win);
    if (!ownsOperation()) return null;
    let ordered: Window[];
    if (group.some((member) => windowSystem(member).usesIndependentStack())) {
      const ownedInGroup = new Set(
        this.#ownedDescendants(win).filter((owned) => group.includes(owned)),
      );
      ordered = [
        ...group.filter((member) => member !== win && !ownedInGroup.has(member)),
        win,
        ...group.filter((member) => ownedInGroup.has(member)),
      ];
    } else if (group.length < 2) ordered = [...group];
    else {
      const frames = new Map<Window, ReturnType<Window["frame"]>>();
      for (const member of group) {
        frames.set(member, member.frame());
        if (!ownsOperation()) return null;
      }
      ordered = this.#shadowOrder(
        group
          .map((appWindow) => {
            const frame = frames.get(appWindow);
            if (!frame) throw new Error("Window group is missing its captured frame");
            return { window: appWindow, frame };
          })
          .sort((a, b) => a.frame.left + a.frame.top - b.frame.left - b.frame.top)
          .map(({ window: appWindow }) => appWindow),
        frames,
      );
    }
    const orderedSet = new Set(ordered);
    // A sheet is part of its parent: active exactly while the parent is, so
    // the focus inside it shows (the renderers draw no focus look in an
    // inactive window) and it composites as an active window does.
    const sheets = new Set(this.#sheetsOf(ordered));
    // A current screen modal stays active whatever is raised under it.
    const modals = new Set(
      this.#transients.filter((t) => t.parent === null && t.current()).map((t) => t.win),
    );
    // Tool windows are part of their owner: the owner and its tool windows
    // are active together, whichever of them is raised.
    const tools = new Set(this.#toolFamilies(ordered));
    const raiseOver = this.#ownedDescendants(win).filter((owned) => !orderedSet.has(owned));
    const raiseUnder = this.#familyUnder(win).filter(
      (each) => !orderedSet.has(each) && !raiseOver.includes(each),
    );
    const deactivated: Array<ReturnType<Window["applyFrameState"]>> = [];
    for (const item of this.windows()) {
      if (!ownsOperation()) return null;
      if (
        !orderedSet.has(item) &&
        !sheets.has(item) &&
        !tools.has(item) &&
        !modals.has(item) &&
        windowSystem(item).frameState().active
      ) {
        if (!ownsOperation()) return null;
        const transition = windowSystem(item).applyFrameState({ active: false });
        if (!transition.current() || !ownsOperation()) return null;
        deactivated.push(transition);
      }
    }
    const activated: Array<{
      item: Window;
      transition: ReturnType<Window["applyFrameState"]>;
    }> = [];
    const sheetsActivated: Array<ReturnType<Window["applyFrameState"]>> = [];
    let windowTransition: ReturnType<Window["applyFrameState"]> | null = null;
    for (const item of [...raiseUnder, ...ordered, ...raiseOver]) {
      if (!ownsOperation() || !this.#isRegistered(item)) return null;
      item.setGeometry({ zIndex: this.#nextZ(item) });
      if (!ownsOperation() || !this.#isRegistered(item)) return null;
      if (orderedSet.has(item)) {
        const transition = windowSystem(item).applyFrameState({ active: true, attention: false });
        if (!transition.current() || !ownsOperation()) return null;
        if (item === win) windowTransition = transition;
        activated.push({ item, transition });
      } else if ((sheets.has(item) || tools.has(item)) && !windowSystem(item).frameState().active) {
        // Not pushed on the active stack: the parent stays the active window.
        const transition = windowSystem(item).applyFrameState({ active: true, attention: false });
        if (!transition.current() || !ownsOperation()) return null;
        sheetsActivated.push(transition);
      }
    }
    // A tool window of the family that was not raised (the owner's other
    // floats) takes the look too, where it is.
    const raised = new Set([...raiseUnder, ...ordered, ...raiseOver]);
    for (const item of tools) {
      if (raised.has(item) || windowSystem(item).frameState().active) continue;
      if (!ownsOperation() || !this.#isRegistered(item)) return null;
      const transition = windowSystem(item).applyFrameState({ active: true, attention: false });
      if (!transition.current() || !ownsOperation()) return null;
      sheetsActivated.push(transition);
    }
    stackDebug("raise", () => ({
      target: win.label(),
      group: windowSystem(win).group(),
      order: [...raiseUnder, ...ordered, ...raiseOver].map((item) => ({
        label: item.label(),
        zIndex: windowSystem(item).authoredGeometry().zIndex,
      })),
      transients: this.#transients
        .filter((item) => item.current())
        .map((item) => ({
          label: item.win.label(),
          parent: item.parent?.label() ?? null,
          zIndex: windowSystem(item.win).authoredGeometry().zIndex,
        })),
    }));
    if (
      !windowTransition?.current() ||
      !ownsOperation() ||
      deactivated.some((transition) => !transition.current()) ||
      sheetsActivated.some((transition) => !transition.current()) ||
      activated.some(({ transition }) => !transition.current())
    )
      return null;
    for (const { item } of activated) {
      this.#activeStack = this.#activeStack.filter((member) => member !== item);
      this.#activeStack.push(item);
    }
    this.#syncInputLead(win, ownsOperation);
    if (!windowTransition.current() || !ownsOperation()) return null;
    // Skia has no DOM frame attribute observer. Publish activation only after
    // the stack is updated so task buttons and guest hosts see the new lead.
    queueMicrotask(() => {
      // A later frame-only write (for example guest focus or attention) may
      // supersede the transition receipt without changing the active lead.
      if (ownsOperation()) this.#callbacks.windowsChanged();
    });
    return {
      state: windowTransition.state,
      revision: windowTransition.revision,
      current: () =>
        windowTransition.current() &&
        ownsOperation() &&
        deactivated.every((transition) => transition.current()) &&
        sheetsActivated.every((transition) => transition.current()) &&
        activated.every(({ transition }) => transition.current()),
    };
  }

  focusPrevious(): void {
    const operation = ++this.#activationOperation;
    const ownsOperation = () => !this.#disposed && operation === this.#activationOperation;
    for (let index = this.#activeStack.length - 1; index >= 0; index--) {
      if (!ownsOperation()) return;
      const candidate = this.#activeStack[index];
      if (!candidate) continue;
      if (
        this.#isRegistered(candidate) &&
        candidate._presentationAlive() &&
        !windowSystem(candidate).frameState().pinned &&
        !windowSystem(candidate).frameState().offDesktop &&
        !windowSystem(candidate).frameState().minimized &&
        !windowSystem(candidate).frameState().closed
      ) {
        if (!ownsOperation()) return;
        this.bringToFront(candidate);
        return;
      }
    }
    const visible: Array<{ window: Window; zIndex: number }> = [];
    for (const candidate of this.windows()) {
      if (!ownsOperation()) return;
      if (!candidate._presentationAlive()) continue;
      const state = windowSystem(candidate).frameState();
      // One that is closing is on its way out: activating it would keep it.
      if (state.pinned || state.offDesktop || state.minimized || state.closed) continue;
      if (this.#ownerAway(candidate)) continue;
      const zIndex = windowSystem(candidate).authoredGeometry().zIndex ?? 0;
      if (!ownsOperation()) return;
      visible.push({ window: candidate, zIndex });
    }
    visible.sort((a, b) => b.zIndex - a.zIndex);
    if (visible[0] && ownsOperation()) {
      this.bringToFront(visible[0].window);
    } else if (ownsOperation()) {
      // The last window can be minimized without a replacement to raise.
      // Consumers still need the edge to clear their previous active state.
      queueMicrotask(() => {
        if (ownsOperation()) this.#callbacks.windowsChanged();
      });
    }
  }

  removeFromActiveStack(win: Window): void {
    this.#activationOperation++;
    this.#activeStack = this.#activeStack.filter((candidate) => candidate !== win);
    this.#clearInputLead(win);
  }

  /** The window keys go to (the selected input lead), or null. */
  inputLead(): Window | null {
    return this.#selectedInputLead;
  }

  activeWindow(): Window | null {
    for (let index = this.#activeStack.length - 1; index >= 0; index--) {
      const candidate = this.#activeStack[index];
      if (!candidate) continue;
      if (!this.#isRegistered(candidate)) continue;
      const state = windowSystem(candidate).frameState();
      if (state.active && !state.pinned && !state.minimized) return candidate;
    }
    return null;
  }

  /** Every registered window, most recently active first; windows that left
   *  the active stack (minimized ones) follow, frontmost first. */
  recentWindows(): readonly Window[] {
    const recent: Window[] = [];
    for (let index = this.#activeStack.length - 1; index >= 0; index--) {
      const candidate = this.#activeStack[index];
      if (!candidate) continue;
      if (this.#isRegistered(candidate) && !recent.includes(candidate)) recent.push(candidate);
    }
    const rest = this.windows()
      .filter((candidate) => !recent.includes(candidate))
      .map((win) => ({ win, z: windowSystem(win).authoredGeometry().zIndex ?? 0 }))
      .sort((a, b) => b.z - a.z)
      .map(({ win }) => win);
    return [...recent, ...rest];
  }

  activeGroup(): string | null {
    const active = this.activeWindow();
    return active ? windowSystem(active).group() : null;
  }

  frontmost(app?: string): Window | null {
    for (let index = this.#activeStack.length - 1; index >= 0; index--) {
      const candidate = this.#activeStack[index];
      if (!candidate) continue;
      if (this.#isRegistered(candidate) && (app === undefined || candidate.app() === app))
        return candidate;
    }
    const all = this.windows().filter(
      (candidate) =>
        (app === undefined || candidate.app() === app) &&
        !windowSystem(candidate).frameState().closed,
    );
    return (
      all.find(
        (candidate) =>
          !windowSystem(candidate).frameState().minimized && !this.#ownerAway(candidate),
      ) ??
      all.filter((candidate) => !this.#ownerAway(candidate)).at(-1) ??
      null
    );
  }

  /** Shared semantic show policy. Presentation adapters may decorate accepted
   * transitions, but roster, group, activation, and input ownership stay here. */
  show(win: Window, { bringToFront = true }: { bringToFront?: boolean } = {}): readonly Window[] {
    const record = this.#registrations.get(win);
    if (!record?.active) return [];
    const stillActive = () => record.active;
    const members = this.members(win);
    const transitions = new Map<Window, ReturnType<Window["applyFrameState"]>>();
    for (const member of members) {
      if (isWindowUserClosed(member)) continue;
      this.#cancelHide(member);
      if (!this.#isRegistered(member)) continue;
      transitions.set(
        member,
        windowSystem(member).applyFrameState({ closed: false, visible: false, minimized: false }),
      );
    }
    const shown: Window[] = [];
    for (const member of members) {
      const transition = transitions.get(member);
      if (!transition?.current() || !this.#isRegistered(member)) continue;
      const revealed = windowSystem(member).applyFrameState({ visible: true });
      if (revealed.current() && this.#isRegistered(member)) shown.push(member);
    }
    if (bringToFront && stillActive()) this.bringToFront(win);
    return shown;
  }

  /** Taskbar minimization retains the open process and never emits a close settlement. */
  minimize(win: Window): void {
    const lead = this.registration(win);
    if (!lead?.current() || !win.canMinimize()) return;
    const members = this.members(win).map((member) => ({
      member,
      registration: this.registration(member),
    }));
    for (const { member, registration } of members) {
      if (!lead.current() || !registration?.current() || isWindowUserClosed(member)) continue;
      this.#cancelHide(member);
      const transition = windowSystem(member).applyFrameState({ minimized: true, active: false });
      if (!transition.current() || !registration.current()) continue;
      this.removeFromActiveStack(member);
    }
    if (lead.current()) {
      this.focusPrevious();
      lead.changed();
    }
  }

  /** Shared semantic retained-hide policy. The exact registration generation
   * owns its delay and settlement, so show/unregister/re-register cancels stale
   * completion without affecting a replacement lifetime. */
  hide(win: Window): void {
    const leadRegistration = this.registration(win);
    if (!leadRegistration) return;
    const members = this.members(win);
    const minimized = new Map<Window, ReturnType<Window["applyFrameState"]>>();
    let settled = false;
    const settleIfComplete = () => {
      if (
        settled ||
        !leadRegistration.current() ||
        members.length === 0 ||
        !members.every(
          (member) =>
            minimized.get(member)?.current() === true &&
            windowSystem(member).frameState().closed &&
            windowSystem(member).frameState().minimized,
        )
      )
        return;
      this.focusPrevious();
      if (!leadRegistration.current()) return;
      settled = true;
      leadRegistration.retainedSettlement();
    };
    for (const member of members) {
      this.#cancelHide(member);
      if (!this.#isRegistered(member)) continue;
      const transition = windowSystem(member).applyFrameState({
        closed: true,
        visible: false,
        active: false,
      });
      if (!transition.current()) continue;
      this.removeFromActiveStack(member);
      const registration = this.registration(member);
      if (!registration) continue;
      let cancel = () => {};
      const over = this.#noteHiding(registration);
      const cancelDelay = registration.delay(this.showHideMilliseconds, () => {
        if (this.#hideDelays.get(member) === cancel) this.#hideDelays.delete(member);
        if (transition.current())
          minimized.set(member, windowSystem(member).applyFrameState({ minimized: true }));
        settleIfComplete();
        over();
      });
      cancel = () => {
        cancelDelay();
        over();
      };
      this.#hideDelays.set(member, cancel);
    }
  }

  hideMember(win: Window, milliseconds = 150): boolean {
    const registration = this.registration(win);
    if (!registration) return false;
    this.#cancelHide(win);
    setWindowUserClosed(win, true);
    const transition = windowSystem(win).applyFrameState({
      closed: true,
      visible: false,
      active: false,
    });
    if (!transition.current() || !registration.current()) return false;
    this.removeFromActiveStack(win);
    let cancel = () => {};
    const over = this.#noteHiding(registration);
    const cancelDelay = registration.delay(milliseconds, () => {
      if (this.#hideDelays.get(win) === cancel) this.#hideDelays.delete(win);
      if (transition.current()) windowSystem(win).applyFrameState({ minimized: true });
      over();
    });
    cancel = () => {
      cancelDelay();
      over();
    };
    this.#hideDelays.set(win, cancel);
    return true;
  }

  /** Tells that a window fades out to be set aside; returns what says that
   * this is over. A window that goes meanwhile ends it too. */
  #noteHiding(registration: DesktopWindowRegistration): () => void {
    let stopWatching = () => {};
    let over = () => {};
    const isOver = new Promise<void>((resolve) => {
      over = () => {
        stopWatching();
        resolve();
      };
    });
    stopWatching = registration.onTerminal(over);
    noteWindowLeaving(registration.window, isOver);
    return over;
  }

  showMember(win: Window): boolean {
    const registration = this.registration(win);
    if (!registration) return false;
    this.#cancelHide(win);
    setWindowUserClosed(win, false);
    const hidden = windowSystem(win).applyFrameState({
      closed: false,
      visible: false,
      minimized: false,
    });
    if (!hidden.current() || !registration.current()) return false;
    const revealed = windowSystem(win).applyFrameState({ visible: true });
    if (!revealed.current() || !registration.current()) return false;
    return this.bringToFront(win)?.current() === true;
  }

  /** Run the renderer-neutral close prompt and publish the accepted-close
   * notification for one exact registration. Browser-only native surfaces
   * use the receipt before invoking their private dismissal action. */
  authorizeClose(
    win: Window,
  ): DesktopWindowCloseAuthorization | null | Promise<DesktopWindowCloseAuthorization | null> {
    const record = this.#registrations.get(win);
    if (!record?.active) return null;
    const prompt = getWindowClosePrompt(win);
    if (prompt)
      return prompt().then((accepted) =>
        accepted ? this.#acceptCloseAuthorization(record) : null,
      );
    return this.#acceptCloseAuthorization(record);
  }

  #acceptCloseAuthorization(
    record: WindowRegistrationRecord,
  ): DesktopWindowCloseAuthorization | null {
    if (!this.#current(record)) return null;
    this.#callbacks.windowClosing(record.window);
    if (!this.#current(record)) return null;
    return Object.freeze({
      window: record.window,
      current: () =>
        !this.#disposed &&
        this.#latestGenerations.get(record.window) === record.generation &&
        (this.#registrations.get(record.window) === record ||
          (record.terminal && this.#registrations.get(record.window) === undefined)),
    });
  }

  async prepareClose(win: Window): Promise<DesktopWindowCloseDecision | null> {
    if (!this.#registrations.get(win)?.active) return { kind: "handled" };
    const pendingAuthorization = this.authorizeClose(win);
    const authorization =
      pendingAuthorization instanceof Promise ? await pendingAuthorization : pendingAuthorization;
    if (!authorization?.current()) return null;
    const deciding = this.#afterAccepted(win, authorization);
    noteWindowLeaving(win, deciding);
    return deciding;
  }

  /** What an accepted close comes to, once the window's own close action (a
   * save, a draft put away) has run. */
  async #afterAccepted(
    win: Window,
    authorization: DesktopWindowCloseAuthorization,
  ): Promise<DesktopWindowCloseDecision | null> {
    const action = getWindowCloseAction(win);
    if (action) {
      const result = await action(win);
      if (!authorization.current()) return null;
      if (result !== "continue-default") return { kind: "handled" };
    }
    // The accepted close already took the window away: its registration
    // ended while the close action ran (a document's close removes its draft
    // file, and the file's watcher retires the window). The close happened,
    // so report it handled — never "refused", which tells a quitting app its
    // window is still open and leaves the app running with no window.
    // Known gap: if `win` led a group, its other members are not torn down
    // here (#prepareDetach needs the lead's live registration). That was so
    // before too (the old path returned null, a refusal, and did nothing);
    // no grouped document window retires itself from its close action today.
    // Detaching the remaining members without the lead is out of scope.
    if (!this.#registrations.get(win)?.active) return { kind: "handled" };
    if (windowSystem(win).group() !== null && !windowSystem(win).isGroupLead()) {
      if (!authorization.current()) return null;
      this.hideMember(win);
      return { kind: "handled" };
    }
    const operation = this.#prepareDetach(win, () => authorization.current());
    return operation ? { kind: "detach", operation } : null;
  }

  /** Prepare an already-accepted physical group teardown. This intentionally
   * does not run close prompts, close actions, or accepted-close callbacks;
   * browser dialog/document adapters use it after their own accepted action. */
  prepareDetach(win: Window): DesktopWindowCloseOperation | null {
    return this.#prepareDetach(win, () => true);
  }

  #prepareDetach(
    win: Window,
    authorizedCurrent: () => boolean,
  ): DesktopWindowCloseOperation | null {
    const leadRecord = this.#registrations.get(win);
    if (!leadRecord?.active || !authorizedCurrent()) return null;
    const members = [...this.members(win)];
    const records = members.map((member) => this.#registrations.get(member));
    if (records.some((record) => !record?.active)) return null;
    const captured = records as WindowRegistrationRecord[];
    const current = (): boolean =>
      !this.#disposed &&
      authorizedCurrent() &&
      captured.every(
        (record) =>
          this.#latestGenerations.get(record.window) === record.generation &&
          (this.#registrations.get(record.window) === record ||
            (record.terminal && this.#registrations.get(record.window) === undefined)),
      );
    const transitions: Array<ReturnType<Window["applyFrameState"]>> = [];
    for (const member of members) {
      if (!current()) return null;
      const transition = windowSystem(member).applyFrameState({
        closed: true,
        visible: false,
        active: false,
      });
      transitions.push(transition);
      if (!transition.current() || !current()) return null;
      this.removeFromActiveStack(member);
      if (!transition.current() || !current()) return null;
    }
    const settleDetached = this.#token(leadRecord).detachedSettlement();
    let settled = false;
    const operation: DesktopWindowCloseOperation = Object.freeze({
      windows: Object.freeze(members),
      current: () =>
        current() &&
        captured.every(
          (record, index) => record.terminal || (transitions.at(index)?.current() ?? false),
        ),
      settle: () => {
        if (settled || !current()) return false;
        if (captured.some((record) => !record.terminal)) return false;
        if (members.some((member) => member.lifecycle !== "disposed")) return false;
        settled = true;
        this.focusPrevious();
        settleDetached();
        return true;
      },
    });
    return operation;
  }

  /** Immediate semantic detach used by non-animated hosts. Browser close
   * prompts/effects remain a presentation adapter around the same registration
   * settlement contract. */
  async close(win: Window): Promise<boolean> {
    const decision = await this.prepareClose(win);
    if (!decision) return false;
    if (decision.kind === "handled") return true;
    const failures: unknown[] = [];
    let canceled = !decision.operation.current();
    for (const member of decision.operation.windows) {
      if (canceled || !decision.operation.current()) {
        canceled = true;
        break;
      }
      try {
        member.dispose();
      } catch (error) {
        failures.push(error);
      }
      if (!decision.operation.current()) canceled = true;
    }
    if (!canceled) {
      try {
        if (!decision.operation.current() || !decision.operation.settle()) canceled = true;
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "Semantic window close failed");
    return !canceled;
  }

  notifyDeactivated(win: Window): void {
    this.#clearInputLead(win);
  }

  deactivateDesktop(): void {
    const operation = ++this.#activationOperation;
    const ownsOperation = () => operation === this.#activationOperation;
    let changed = false;
    for (const win of this.windows()) {
      if (!ownsOperation() || !this.#isRegistered(win)) return;
      if (!windowSystem(win).frameState().active) continue;
      const transition = windowSystem(win).applyFrameState({ active: false });
      if (!transition.current() || !ownsOperation()) return;
      changed = true;
      this.#clearInputLead(win);
      if (!transition.current() || !ownsOperation()) return;
    }
    if (changed && ownsOperation()) {
      queueMicrotask(() => {
        if (ownsOperation()) this.#callbacks.windowsChanged();
      });
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#activationOperation++;
    this.#departingTransients.clear();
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
        windowSystem(selected).selectInputLead(false);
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
      unregister: () => {
        this.#unregister(record, true);
      },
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

  #cancelHide(win: Window): void {
    const cancel = this.#hideDelays.get(win);
    if (!cancel) return;
    this.#hideDelays.delete(win);
    cancel();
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

  /** For each of `windows`, the window its tool windows belong to (itself,
   *  or the owner a tool window hangs from) and every tool window of that
   *  owner, tool windows of tool windows included. */
  #toolFamilies(windows: readonly Window[]): Window[] {
    const out = new Set<Window>();
    for (const win of windows) {
      let root = win;
      const seen = new Set<Window>();
      while (!seen.has(root) && this.#owners.get(root)?.tool) {
        seen.add(root);
        const owner = this.#ownerFor(root);
        if (!owner) break;
        root = owner;
      }
      const tools = this.#ownedDescendants(root).filter(
        (owned) => this.#owners.get(owned)?.tool === true && this.#ownerFor(owned) !== null,
      );
      if (!tools.length) continue;
      out.add(root);
      for (const tool of tools) out.add(tool);
    }
    return [...out];
  }

  /** The current sheets on `parents`, and the sheets on those sheets. */
  #sheetsOf(parents: readonly Window[]): Window[] {
    const out: Window[] = [];
    let frontier = [...parents];
    while (frontier.length) {
      const next = this.#transients
        .filter((t) => t.parent !== null && frontier.includes(t.parent) && t.current())
        .map((t) => t.win)
        .filter((sheet) => !out.includes(sheet));
      out.push(...next);
      frontier = next;
    }
    return out;
  }

  /** Whether a window `win` belongs to is minimized or rolled up: `win` is out
   *  of sight with it. */
  #ownerAway(win: Window): boolean {
    return this.#ownerChain(win).some((owner) => {
      const { minimized, collapsed } = windowSystem(owner).frameState();
      return minimized || collapsed;
    });
  }

  /** What `win` is raised over: its owners, and what else they own, which
   *  stays above them. From the bottom, each over its own owner, otherwise in
   *  the order they are in. */
  #familyUnder(win: Window): Window[] {
    const chain = this.#ownerChain(win);
    const [root] = chain;
    if (!root) return [];
    const line = new Set([...chain, win]);
    const z = (each: Window) => windowSystem(each).authoredGeometry().zIndex ?? 0;
    const family = this.#ownedDescendants(root);
    const out: Window[] = [];
    const add = (each: Window) => {
      if (out.includes(each) || each === win) return;
      out.push(each);
      family
        .filter((owned) => this.#ownerFor(owned) === each)
        .sort((a, b) => Number(line.has(a)) - Number(line.has(b)) || z(a) - z(b))
        .forEach(add);
    };
    add(root);
    return out;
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
    type ShadowNode = {
      window: Window;
      frame: ReturnType<Window["frame"]>;
      indegree: number;
      edges: ShadowNode[];
    };
    const byWindow = new Map<Window, ShadowNode>();
    for (const appWindow of input) {
      const frame = frames.get(appWindow);
      if (!frame) throw new Error("Window shadow ordering requires a captured frame");
      byWindow.set(appWindow, { window: appWindow, frame, indegree: 0, edges: [] });
    }
    const nodes = input.map((appWindow) => {
      const node = byWindow.get(appWindow);
      if (!node) throw new Error("Window shadow node was not initialized");
      return node;
    });
    for (const a of nodes)
      for (const b of nodes)
        if (a !== b && this.#shadows(a.frame, b.frame)) {
          a.edges.push(b);
          b.indegree++;
        }
    const ready = nodes.filter((node) => node.indegree === 0);
    const out: Window[] = [];
    for (let node = ready.shift(); node; node = ready.shift()) {
      out.push(node.window);
      for (const target of node.edges) {
        target.indegree--;
        if (target.indegree === 0) ready.push(target);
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

  /** Of the open questions about permission the one that can be answered now
   *  (dialog/internal/in-front.ts) lies over the others. */
  frontQuestion(win: Window | null): void {
    const before = this.#frontQuestion;
    this.#frontQuestion = win;
    for (const each of [before, win])
      if (each && this.#isRegistered(each)) each.setGeometry({ zIndex: this.#nextZ(each) });
  }

  /** A question lies over every window, wherever its parent is, and the one that
   *  can be answered over everything a program can show. */
  #questionZ(win: Window): number {
    return win === this.#frontQuestion ? WINDOW_Z.asked + 1 : WINDOW_Z.question + 1;
  }

  /** A sheet lies on its parent. */
  #sheetZ(sheet: Window, parentZ: number): number {
    const onParent = parentZ + 2;
    return windowSystem(sheet).isQuestion() ? Math.max(onParent, this.#questionZ(sheet)) : onParent;
  }

  #nextZ(win: Window): number {
    const transient = this.#transients.find((item) => item.win === win);
    if (transient) {
      if (transient.parent) {
        let parentZ =
          windowSystem(transient.parent).authoredGeometry().zIndex ?? WINDOW_Z.windowBase;
        if (parentZ >= WINDOW_Z.windowBase && parentZ < WINDOW_Z.alwaysOnTop) {
          if (parentZ + 2 >= WINDOW_Z.alwaysOnTop) {
            this.#compactOrdinaryZ(win);
            parentZ =
              windowSystem(transient.parent).authoredGeometry().zIndex ?? WINDOW_Z.windowBase;
          }
        }
        return this.#sheetZ(win, parentZ);
      }
      if (win === this.#frontQuestion) return this.#questionZ(win);
      return (
        WINDOW_Z.dialog +
        this.#transients.filter((item) => item.parent === null).indexOf(transient) * 4 +
        1
      );
    }
    if (windowSystem(win).isQuestion()) return this.#questionZ(win);
    if (windowSystem(win).frameState().pinned) {
      this.#nextStickyZ++;
      if (this.#nextStickyZ >= WINDOW_Z.windowBase) this.#nextStickyZ = WINDOW_Z.sticky + 1;
      return this.#nextStickyZ;
    }
    if (windowSystem(win).isAlwaysOnTop()) {
      this.#nextAlwaysOnTopZ++;
      if (this.#nextAlwaysOnTopZ >= WINDOW_Z.modal)
        this.#nextAlwaysOnTopZ = WINDOW_Z.alwaysOnTop + 1;
      return this.#nextAlwaysOnTopZ;
    }
    // An ordinary window reserves the next two slots for an attached backdrop
    // and sheet. It also clears any live sheets above older owners, including
    // nested sheets, before taking the next ordinary slot.
    for (const sheet of this.#transients) {
      if (!sheet.parent || !sheet.current()) continue;
      const sheetZ = windowSystem(sheet.win).authoredGeometry().zIndex;
      if (sheetZ != null && sheetZ < WINDOW_Z.alwaysOnTop)
        this.#nextWindowZ = Math.max(this.#nextWindowZ, sheetZ);
    }
    // Compact before the next ordinary window and its reserved sheet slot
    // would cross into the always-on-top band. Wrapping the counter alone
    // would put the newly raised window behind every older high-z window.
    if (this.#nextWindowZ + 3 + 2 >= WINDOW_Z.alwaysOnTop) this.#compactOrdinaryZ(win);
    this.#nextWindowZ += 3;
    return this.#nextWindowZ;
  }

  #compactOrdinaryZ(pending: Window): void {
    const ordinary = this.windows()
      .filter(
        (item) =>
          item !== pending &&
          !this.#transients.some((transient) => transient.win === item && transient.current()) &&
          !windowSystem(item).frameState().pinned &&
          !windowSystem(item).isAlwaysOnTop() &&
          !windowSystem(item).isQuestion(),
      )
      .sort(
        (a, b) =>
          (windowSystem(a).authoredGeometry().zIndex ?? 0) -
          (windowSystem(b).authoredGeometry().zIndex ?? 0),
      );
    this.#nextWindowZ = WINDOW_Z.windowBase;
    const placeSheets = (parent: Window, parentZ: number, seen: Set<Window>): void => {
      for (const sheet of this.#transients) {
        if (sheet.parent !== parent || !sheet.current() || sheet.win === pending) continue;
        if (seen.has(sheet.win)) continue;
        seen.add(sheet.win);
        const sheetZ = this.#sheetZ(sheet.win, parentZ);
        sheet.win.setGeometry({ zIndex: sheetZ });
        if (sheetZ < WINDOW_Z.alwaysOnTop) this.#nextWindowZ = Math.max(this.#nextWindowZ, sheetZ);
        placeSheets(sheet.win, sheetZ, seen);
      }
    };
    for (const item of ordinary) {
      this.#nextWindowZ += 3;
      item.setGeometry({ zIndex: this.#nextWindowZ });
      placeSheets(item, this.#nextWindowZ, new Set([item]));
    }
    stackDebug("compact", () => ({
      order: ordinary.map((item) => ({
        label: item.label(),
        zIndex: windowSystem(item).authoredGeometry().zIndex,
      })),
      nextWindowZ: this.#nextWindowZ,
    }));
  }

  #syncInputLead(win: Window, current: () => boolean): void {
    win = this.inputWindow(win);
    const fallback = windowSystem(win).group()
      ? (this.members(win).find((candidate) => windowSystem(candidate).isGroupLead()) ?? win)
      : win;
    if (!current()) return;
    const nextFallback = fallback === win ? null : fallback;
    // Reaffirm an already selected root too: its fallback may have retired
    // and remounted since the last activation.
    if (this.#selectedInputLead === win) {
      windowSystem(win).selectInputLead(true, nextFallback ?? undefined);
      if (current()) this.#releaseFocusOutside(win);
      return;
    }
    const previous = this.#selectedInputLead;
    if (previous) windowSystem(previous).selectInputLead(false);
    if (!current()) return;
    this.#selectedInputLead = win;
    windowSystem(win).selectInputLead(true, nextFallback ?? undefined);
    if (!current() && this.#selectedInputLead === win) {
      this.#selectedInputLead = null;
    } else this.#releaseFocusOutside(win);
  }

  /** The keys now go to `lead`: a window outside its owner tree gives up the
   *  keyboard focus it holds, including another member of the same group.
   *  A native press usually moves focus by itself. A toolbar button or
   *  calculator key with `focusOnPress(false)`, or a titlebar drag, leaves it
   *  behind. A floating tool window and its owner, or a sheet and its parent,
   *  share the keyboard. */
  #releaseFocusOutside(lead: Window): void {
    const treeOf = (win: Window): Window => this.#ownerChain(win)[0] ?? win;
    const tree = treeOf(lead);
    for (const other of this.windows())
      if (treeOf(other) !== tree) windowSystem(other).releaseInputFocus();
  }

  #clearInputLead(win: Window): void {
    if (this.#selectedInputLead !== win) return;
    this.#selectedInputLead = null;
    windowSystem(win).selectInputLead(false);
  }

  #assertLive(): void {
    if (this.#disposed) throw new Error("Desktop window system is disposed");
  }
}
