import { requiredValue } from "./invariant.ts";
import type {
  KeyInput,
  KeySequenceRoute,
  KeySequenceRouteLease,
  RouteAwareKeyboardBroker,
} from "../../platform/keyboard.ts";
import type {
  PointerDownReport,
  WidgetEventResponse,
  WidgetId,
} from "../../platform/renderer/types.ts";
import { desktopInputGrab } from "../../platform/desktop-input-grab.ts";
import { keyDbg, keyDebugEnabled } from "../../platform/tab-routing-debug.ts";
import { windowBudget } from "../../platform/window-budget.ts";
import { FocusScope, type FocusOwner, type FocusReceipt } from "./focus-scope.ts";
import { KeyHoldContext, withKeyHold } from "./key-hold.ts";
import type { ControlKeyDefault } from "./key-hold-policy.ts";
import { richTextKeyDefault } from "./text-keys.ts";

export interface KeyOperationReceipt {
  current(): boolean;
  cancel(): void;
}

/** Stack-scoped acquisition sink supplied only while one exact key route delivers. */
export interface KeyOperationJournal {
  own(receipt: KeyOperationReceipt): void;
}

export interface RootKeyRoute {
  readonly alive: () => boolean;
  readonly captureRoute: (id: FocusOwner<RootKeyRoute>["id"]) => () => boolean;
  readonly focusLost: (id: FocusOwner<RootKeyRoute>["id"]) => void;
  readonly focusGained: (id: FocusOwner<RootKeyRoute>["id"]) => void;
  readonly ownsFocus: (id: FocusOwner<RootKeyRoute>["id"]) => boolean;
  readonly focusEligible: (id: FocusOwner<RootKeyRoute>["id"]) => boolean;
  /** Ask the renderer to focus `id` again (a takeover surface handing focus
   *  back); true when the focus landed. */
  readonly restoreFocus: (id: FocusOwner<RootKeyRoute>["id"]) => boolean;
  readonly localKeyContext?: (id: FocusOwner<RootKeyRoute>["id"], input: KeyInput) => boolean;
  readonly publicKey: (id: FocusOwner<RootKeyRoute>["id"], input: KeyInput) => WidgetEventResponse;
  /** A key with no focused widget, as the selected root's own key stroke:
   *  a window hears the keys typed into it whether or not anything inside
   *  it has the focus. */
  readonly rootKey?: (input: KeyInput) => WidgetEventResponse;
  readonly shortcut: (input: KeyInput) => WidgetEventResponse;
  readonly keyDefault: (id: WidgetId, input: KeyInput) => ControlKeyDefault;
  readonly keyAlive: (id: WidgetId) => boolean;
  readonly replayKeyDefault: (id: WidgetId | null, input: KeyInput) => string | undefined;
  readonly runDeferredCommands: (input: KeyInput, id: WidgetId | null) => boolean;
  readonly rendererDefault: (
    id: FocusOwner<RootKeyRoute>["id"],
    input: KeyInput,
    response: WidgetEventResponse,
    shortcutConsumed: boolean,
    journal: KeyOperationJournal,
  ) => KeyRoutingResult;
  readonly noFocusDefault: (input: KeyInput, response: WidgetEventResponse) => KeyRoutingResult;
  /** The window frame a key routed to this root is charged to (#1969). */
  readonly budgetFrame?: WidgetId;
}

/** One mounted root's part in outside-press delivery. */
export interface OutsidePressRoute {
  readonly alive: () => boolean;
  /** This root's widgets that hear presses outside them and are off the path. */
  readonly outsidePressCandidates: (targetWidgets: readonly WidgetId[]) => readonly WidgetId[];
  readonly deliverOutsidePress: (id: WidgetId, report: PointerDownReport) => WidgetEventResponse;
}

/** Tell every candidate in `routes` about one press. Candidates are collected
 *  before any handler runs: a popup a handler opens on this press is not
 *  dismissed by it, and a root a handler disposes hears nothing more. */
export function deliverOutsidePress(
  routes: Iterable<OutsidePressRoute>,
  report: PointerDownReport,
): WidgetEventResponse {
  const pending: Array<readonly [OutsidePressRoute, WidgetId]> = [];
  for (const route of routes)
    if (route.alive())
      for (const id of route.outsidePressCandidates(report.targetWidgets))
        pending.push([route, id]);
  let response: WidgetEventResponse = { type: "ignored" };
  for (const [route, id] of pending)
    if (route.alive()) response = mergeResponse(response, route.deliverOutsidePress(id, report));
  return response;
}

export interface KeyRoutingResult {
  readonly handled: boolean;
  readonly response: WidgetEventResponse;
  readonly nativeDefault: "allow" | "suppress";
  readonly held?: boolean;
}

interface LeadReceipt {
  readonly root: RootKeyRoute | null;
  current(): boolean;
}

interface CapturedRoute {
  readonly focus: FocusReceipt<RootKeyRoute>;
  readonly focusAttachment: (() => boolean) | null;
  readonly lead: LeadReceipt;
  readonly fallback: RootKeyRoute | null;
}

interface SequenceRoute extends CapturedRoute {
  readonly lease: KeySequenceRouteLease;
  readonly operations: Set<KeyOperationReceipt>;
  journal: KeyOperationJournal;
  valid: boolean;
  deliveryDepth: number;
  retirementPending: boolean;
  terminalPending: boolean;
  completed: boolean;
}

const suppressesDefault = (response: WidgetEventResponse): boolean =>
  response.type === "prevent-default" || response.type === "consume";

const mergeResponse = (
  first: WidgetEventResponse,
  second: WidgetEventResponse,
): WidgetEventResponse => {
  if (first.type === "consume" || second.type === "consume") return { type: "consume" };
  if (first.type === "ignored") return second;
  if (second.type === "ignored" || first.type === second.type) return first;
  return { type: "consume" };
};

const stale = (): KeyRoutingResult => ({
  handled: false,
  response: { type: "ignored" },
  nativeDefault: "suppress",
});

const noJournal: KeyOperationJournal = Object.freeze({ own() {} });

const aggregate = (primary: unknown, cleanup: readonly unknown[], message: string): never => {
  if (cleanup.length === 0) throw primary;
  throw new AggregateError([primary, ...cleanup], message);
};

/** One environment keyboard route: focused public event, selected member,
 * group lead fallback, then the focused renderer's closed legacy default. */
export class InputRoutingScope {
  readonly focus = new FocusScope<RootKeyRoute>();
  readonly #outsidePress = new Set<OutsidePressRoute>();
  #lastPress: number | null = null;
  #lead: RootKeyRoute | null = null;
  #fallback: RootKeyRoute | null = null;
  #leadRevision = 0;
  readonly #routes = new Set<SequenceRoute>();
  #delivery: "broker" | "direct" | null = null;

  /** Record how physical keys enter this scope. A scope has exactly ONE
   *  dispatcher: either the environment broker's capture-phase handler, or
   *  the renderers' own tree listeners — never both. Mixing them routes every
   *  key the first pass does not consume a second time, so a single Tab ran
   *  traversal twice and every keyup reached widgets twice (#1022). */
  claimDelivery(delivery: "broker" | "direct"): void {
    if (this.#delivery !== null && this.#delivery !== delivery)
      throw new Error(
        `Input routing scope already receives keys by ${this.#delivery} delivery; ` +
          `a ${delivery} root would dispatch every key a second time`,
      );
    this.#delivery = delivery;
  }

  selectLead(root: RootKeyRoute, selected = true, fallback: RootKeyRoute | null = null): void {
    if (selected) {
      if (root.alive()) this.#setLead(root, fallback?.alive() ? fallback : null);
    } else if (this.#lead === root) this.#setLead(null);
  }

  /** Whether `root` is the one keys go to with nothing focused. */
  leads(root: RootKeyRoute): boolean {
    return this.#lead === root;
  }

  selectLeadIfNone(root: RootKeyRoute): void {
    if (!this.#lead && root.alive()) this.#setLead(root);
  }

  /** Transitional per-event route for renderers that still deliver directly. */
  dispatch(input: KeyInput): KeyRoutingResult {
    const route = this.#capture();
    return this.#dispatchCaptured(route, input, noJournal, () => this.#capturedCurrent(route));
  }

  /** Capture one broker-owned semantic route. Repeat and terminal samples never
   * resolve a later focus owner, lead, registration, or attachment. */
  captureSequence(lease: KeySequenceRouteLease): KeySequenceRoute {
    const captured = this.#capture();
    const record: SequenceRoute = {
      ...captured,
      lease,
      operations: new Set(),
      journal: noJournal,
      valid: true,
      deliveryDepth: 0,
      retirementPending: false,
      terminalPending: false,
      completed: false,
    };
    record.journal = Object.freeze({
      own: (receipt: KeyOperationReceipt) => {
        if (record.deliveryDepth === 0)
          throw new Error("Keyboard operations may only be journaled during route delivery");
        // Admission has already committed the operation before it reaches this
        // pure insertion point. Keep its exact receipt even when an earlier
        // callback invalidated the route; outermost retirement owns cleanup.
        record.operations.add(receipt);
      },
    });
    this.#routes.add(record);

    return {
      deliver: (input) => {
        this.#deliver(record, input);
      },
      cancel: () => {
        this.#cancel(record);
      },
    };
  }

  /** Mark every stale captured route before focus lifecycle callbacks run.
   * The returned finisher retires only that entry snapshot. */
  invalidateStaleRoutes(): () => readonly unknown[] {
    const staleRoutes = Object.freeze(
      Array.from(this.#routes).filter((route) => {
        if (!route.valid || route.completed || this.#capturedCurrent(route)) return false;
        route.valid = false;
        route.retirementPending = true;
        return true;
      }),
    );
    return () => this.#retireInvalid(staleRoutes);
  }

  /** Join outside-press delivery: presses any root reports reach this one. */
  addOutsidePressRoute(route: OutsidePressRoute): void {
    this.#outsidePress.add(route);
  }

  /** One physical pointer-down, from whichever root's renderer saw it. */
  pointerDown(report: PointerDownReport): WidgetEventResponse {
    if (report.press === this.#lastPress) return { type: "ignored" };
    this.#lastPress = report.press;
    // A press on a mode over the desktop is not outside what the mode is over.
    if (desktopInputGrab()) return { type: "ignored" };
    return deliverOutsidePress(this.#outsidePress, report);
  }

  removeOutsidePressRoute(route: OutsidePressRoute): void {
    this.#outsidePress.delete(route);
  }

  remove(root: RootKeyRoute): void {
    this.focus.removeRoot(root);
    if (this.#lead === root) {
      this.#lead = null;
      this.#fallback = null;
      this.#leadRevision++;
    }
    if (this.#fallback === root) {
      this.#fallback = null;
      this.#leadRevision++;
    }
    const finish = this.invalidateStaleRoutes();
    const failures = finish();
    if (failures.length) throw new AggregateError(failures, "Input route removal failed");
  }

  #setLead(root: RootKeyRoute | null, fallback: RootKeyRoute | null = null): void {
    if (this.#lead === root && this.#fallback === fallback) return;
    this.#lead = root;
    this.#fallback = fallback;
    this.#leadRevision++;
    const finish = this.invalidateStaleRoutes();
    const failures = finish();
    if (failures.length) throw new AggregateError(failures, "Input lead transition failed");
  }

  #capture(): CapturedRoute {
    const focus = this.focus.capture();
    return {
      focus,
      focusAttachment: focus.owner?.root.captureRoute(focus.owner.id) ?? null,
      lead: this.#captureLead(),
      fallback: this.#fallback,
    };
  }

  #captureLead(): LeadReceipt {
    const root = this.#lead;
    const revision = this.#leadRevision;
    return Object.freeze({
      root,
      current: () => revision === this.#leadRevision && root === this.#lead,
    });
  }

  #capturedCurrent(route: CapturedRoute): boolean {
    const owner = route.focus.owner;
    if (!route.focus.current()) return false;
    if (
      owner &&
      (!route.focusAttachment?.() || !owner.root.alive() || !owner.root.ownsFocus(owner.id))
    )
      return false;
    return (
      route.lead.current() &&
      (!route.lead.root || route.lead.root.alive()) &&
      (!route.fallback || route.fallback.alive())
    );
  }

  #deliver(record: SequenceRoute, input: KeyInput): void {
    if (record.completed) return;
    record.deliveryDepth++;
    let failed = false;
    let primary: unknown;
    try {
      if (!record.valid || !this.#capturedCurrent(record)) {
        record.valid = false;
        record.retirementPending = true;
        const result = stale();
        if (keyDebugEnabled())
          keyDbg("broker", { ...sequenceTrace(record), stale: true, ...routeTrace(input, result) });
        this.#applyResult(input, result);
      } else {
        const result = this.#dispatchCaptured(
          record,
          input,
          record.journal,
          () => record.valid && this.#capturedCurrent(record),
        );
        if (keyDebugEnabled())
          keyDbg("broker", { ...sequenceTrace(record), ...routeTrace(input, result) });
        this.#applyResult(input, result);
        if (!this.#capturedCurrent(record)) {
          record.valid = false;
          record.retirementPending = true;
        }
      }
    } catch (error) {
      failed = true;
      primary = error;
    } finally {
      record.deliveryDepth--;
    }

    if (!failed && input.kind === "up") record.terminalPending = true;
    if (record.deliveryDepth > 0) {
      if (failed) throw primary;
      return;
    }

    const cleanup: unknown[] = [];
    const isCompleted = () => record.completed;
    if (isCompleted()) {
      cleanup.push(...this.#cancelOperations(record));
    } else if (record.retirementPending) {
      try {
        record.lease.retire();
      } catch (error) {
        cleanup.push(error);
      }
      // A nested terminal sample may already have completed the broker route,
      // making its lease inert while this outer delivery still owns newly
      // admitted operations. Finalize that local ownership synchronously.
      if (!isCompleted()) cleanup.push(...this.#completeRecord(record));
    } else if (record.terminalPending) {
      cleanup.push(...this.#completeRecord(record));
    }
    if (failed) return aggregate(primary, cleanup, "Semantic keyboard delivery failed");
    if (cleanup.length === 1) throw cleanup[0];
    if (cleanup.length > 1)
      throw new AggregateError(cleanup, "Semantic keyboard route retirement failed");
  }

  #completeRecord(record: SequenceRoute): unknown[] {
    if (!record.completed) {
      record.completed = true;
      record.valid = false;
      record.retirementPending = false;
      record.terminalPending = false;
      this.#routes.delete(record);
    }
    return this.#cancelOperations(record);
  }

  #cancel(record: SequenceRoute): void {
    if (record.completed) return;
    record.valid = false;
    record.retirementPending = false;
    record.completed = true;
    this.#routes.delete(record);
    const failures = this.#cancelOperations(record);
    if (failures.length)
      throw new AggregateError(failures, "Semantic keyboard operation cancellation failed");
  }

  #cancelOperations(record: SequenceRoute): unknown[] {
    const operations = Object.freeze([...record.operations]);
    record.operations.clear();
    const failures: unknown[] = [];
    for (const operation of operations) {
      try {
        if (operation.current()) operation.cancel();
      } catch (error) {
        failures.push(error);
      }
    }
    return failures;
  }

  #retireInvalid(routes: readonly SequenceRoute[]): unknown[] {
    const failures: unknown[] = [];
    for (const route of routes) {
      if (route.completed || !route.retirementPending || route.deliveryDepth > 0) continue;
      try {
        route.lease.retire();
      } catch (error) {
        failures.push(error);
      }
    }
    return failures;
  }

  #dispatchCaptured(
    route: CapturedRoute,
    input: KeyInput,
    journal: KeyOperationJournal,
    current: () => boolean,
  ): KeyRoutingResult {
    // A key's handlers and editing default are the time of the window that
    // holds focus (or leads, with nothing focused); a lead's shortcut is the
    // lead's own (`#leadShortcut`).
    const frame = (route.focus.owner?.root ?? route.lead.root)?.budgetFrame;
    const budget = windowBudget();
    const charge = frame === undefined ? 0 : budget.begin(frame, "key");
    try {
      return this.#deliverCaptured(route, input, journal, current);
    } finally {
      budget.end(charge);
    }
  }

  /** A group lead's shortcut runs the lead window's own handler, so it is
   *  charged to the lead even inside the focused window's key slice. */
  #leadShortcut(
    lead: RootKeyRoute,
    focused: RootKeyRoute | null,
    input: KeyInput,
  ): WidgetEventResponse {
    const budget = windowBudget();
    const charge =
      lead !== focused && lead.budgetFrame !== undefined
        ? budget.begin(lead.budgetFrame, "key")
        : 0;
    try {
      return lead.shortcut(input);
    } finally {
      budget.end(charge);
    }
  }

  #deliverCaptured(
    route: CapturedRoute,
    input: KeyInput,
    journal: KeyOperationJournal,
    current: () => boolean,
  ): KeyRoutingResult {
    if (!current()) return stale();
    const owner = route.focus.owner;
    const routedInput =
      owner && owner.root.localKeyContext?.(owner.id, input)
        ? { ...input, inLocalControl: true }
        : input;
    let response: WidgetEventResponse = { type: "ignored" };
    const lead = route.lead.root;
    const root = owner?.root ?? lead;
    const originalId = owner?.id ?? null;
    let frozen: KeyInput | null = null;
    const snapshot = (): KeyInput =>
      (frozen ??= {
        ...routedInput,
        preventDefault() {},
        consume() {},
        stopPropagation() {},
      });
    // Text with the focus that no widget owns (a rich-text editor's own field)
    // takes its keys only as they are pressed, like any editor.
    const controlDefault = (sample: KeyInput): ControlKeyDefault | null => {
      if (originalId !== null) return root?.keyDefault(originalId, sample) ?? null;
      return sample.inText ? richTextKeyDefault(sample) : null;
    };
    const replayDefault = () => root?.replayKeyDefault(originalId, snapshot()) ?? "none";
    const replayShortcut = () => {
      const sample = snapshot();
      let replayResponse: WidgetEventResponse = { type: "ignored" };
      const shortcut = new KeyHoldContext({
        scope: root ?? this,
        sample,
        control: () => controlDefault(sample),
        phase: "shortcut",
        replay: replayDefault,
        alive: () => !!root?.alive() && (originalId === null || root.keyAlive(originalId)),
      });
      if (lead)
        replayResponse = withKeyHold(shortcut, () =>
          this.#leadShortcut(lead, owner?.root ?? null, sample),
        );
      if (replayResponse.type === "ignored" && route.fallback)
        replayResponse = withKeyHold(shortcut, () =>
          this.#leadShortcut(
            requiredValue(route.fallback, "Keyboard fallback route is unavailable"),
            owner?.root ?? lead,
            sample,
          ),
        );
      const answer = shortcut.commit(suppressesDefault(replayResponse));
      if (answer.held || answer.prevented || suppressesDefault(replayResponse)) return "shortcut";
      return replayDefault();
    };
    const publicHold = new KeyHoldContext({
      scope: root ?? this,
      sample: routedInput,
      control: () => controlDefault(routedInput),
      phase: "public",
      replay: () => {
        if (publicHold.commandsDeferred && root?.runDeferredCommands(snapshot(), originalId))
          return "command";
        return replayShortcut();
      },
      alive: () => !!root?.alive() && (originalId === null || root.keyAlive(originalId)),
    });
    if (owner)
      response = withKeyHold(publicHold, () => owner.root.publicKey(owner.id, routedInput));
    else if (lead?.rootKey) {
      const key = lead.rootKey;
      response = withKeyHold(publicHold, () => key.call(lead, routedInput));
    }
    if (!current()) return { ...stale(), handled: response.type !== "ignored", response };
    const publicAnswer = publicHold.commit(suppressesDefault(response));
    if (publicAnswer.prevented) response = mergeResponse(response, { type: "prevent-default" });
    if (publicAnswer.held) {
      const prevented = { type: "prevent-default" } as const;
      if (owner) owner.root.rendererDefault(owner.id, routedInput, prevented, false, journal);
      else lead?.noFocusDefault(routedInput, prevented);
      snapshot();
      return {
        handled: true,
        response: mergeResponse(response, prevented),
        nativeDefault: "suppress",
        held: true,
      };
    }
    if (
      !publicAnswer.prevented &&
      response.type !== "consume" &&
      publicHold.commandsDeferred &&
      root?.runDeferredCommands(snapshot(), originalId)
    )
      return { handled: true, response: { type: "consume" }, nativeDefault: "suppress" };

    let shortcutResponse: WidgetEventResponse = { type: "ignored" };
    const shortcutHold = new KeyHoldContext({
      scope: root ?? this,
      sample: routedInput,
      control: () => controlDefault(routedInput),
      phase: "shortcut",
      replay: replayDefault,
      alive: () => !!root?.alive(),
    });
    if (response.type === "ignored" && routedInput.kind === "down" && lead)
      shortcutResponse = withKeyHold(shortcutHold, () =>
        this.#leadShortcut(lead, owner?.root ?? null, routedInput),
      );
    response = mergeResponse(response, shortcutResponse);
    if (!current()) return { ...stale(), handled: response.type !== "ignored", response };
    const fallbackResponse =
      response.type === "ignored" && routedInput.kind === "down" && route.fallback
        ? withKeyHold(shortcutHold, () =>
            this.#leadShortcut(
              requiredValue(route.fallback, "Keyboard fallback route is unavailable"),
              owner?.root ?? lead,
              routedInput,
            ),
          )
        : ({ type: "ignored" } as const);
    response = mergeResponse(response, fallbackResponse);
    if (!current()) return { ...stale(), handled: response.type !== "ignored", response };
    const shortcutAnswer = shortcutHold.commit(suppressesDefault(response));
    if (shortcutAnswer.prevented) response = mergeResponse(response, { type: "prevent-default" });
    if (shortcutAnswer.held) {
      const prevented = { type: "prevent-default" } as const;
      if (owner) owner.root.rendererDefault(owner.id, routedInput, prevented, false, journal);
      else lead?.noFocusDefault(routedInput, prevented);
      snapshot();
      return {
        handled: true,
        response: mergeResponse(response, prevented),
        nativeDefault: "suppress",
        held: true,
      };
    }
    if (!owner && (suppressesDefault(shortcutResponse) || suppressesDefault(fallbackResponse)))
      return { handled: true, response, nativeDefault: "suppress" };
    if (!owner) {
      if (lead) {
        const result = lead.noFocusDefault(routedInput, response);
        return current() ? result : { ...result, nativeDefault: "suppress" };
      }
      return {
        handled: response.type !== "ignored",
        response,
        nativeDefault: suppressesDefault(response) ? "suppress" : "allow",
      };
    }
    const defaultResult = owner.root.rendererDefault(
      owner.id,
      routedInput,
      response,
      suppressesDefault(shortcutResponse) || suppressesDefault(fallbackResponse),
      journal,
    );
    response = mergeResponse(response, defaultResult.response);
    if (!current())
      return {
        handled: defaultResult.handled || response.type !== "ignored",
        response,
        nativeDefault: "suppress",
      };
    return {
      handled: defaultResult.handled || response.type !== "ignored",
      response,
      nativeDefault:
        defaultResult.nativeDefault === "suppress" || suppressesDefault(response)
          ? "suppress"
          : "allow",
    };
  }

  #applyResult(input: KeyInput, result: KeyRoutingResult): void {
    if (result.nativeDefault === "suppress") input.preventDefault();
    if (result.response.type === "stop-propagation") input.stopPropagation?.();
    if (result.response.type === "consume") input.consume();
  }
}

/** One `[focus-key]` trace line's detail for a routed key. */
export function routeTrace(input: KeyInput, routed: KeyRoutingResult): Record<string, unknown> {
  return {
    kind: input.kind,
    key: input.key,
    handled: routed.handled,
    response: routed.response.type,
    nativeDefault: routed.nativeDefault,
    ...(routed.held ? { held: true } : {}),
  };
}

/** Who a captured key sequence was routed to: the focused widget, else the
 *  lead window (by frame id) that hears keys with nothing focused. */
function sequenceTrace(route: CapturedRoute): Record<string, unknown> {
  return {
    owner: route.focus.owner ? String(route.focus.owner.id) : null,
    lead: route.lead.root ? String(route.lead.root.budgetFrame ?? "unframed") : null,
  };
}

const environmentScopes = new WeakMap<object, InputRoutingScope>();
const installedScopes = new WeakSet();

/** GUI-owned environment scope without adding a GUI runtime dependency to
 * UiEnvironment. */
export function inputRoutingScopeFor(environment: object): InputRoutingScope {
  let scope = environmentScopes.get(environment);
  if (!scope) {
    scope = new InputRoutingScope();
    environmentScopes.set(environment, scope);
  }
  return scope;
}

export function installInputRouting(
  environment: object,
  register: RouteAwareKeyboardBroker,
  own: (dispose: () => void) => void,
): InputRoutingScope {
  const scope = inputRoutingScopeFor(environment);
  if (installedScopes.has(environment)) return scope;
  installedScopes.add(environment);
  const dispose = register(
    "semantic-widget-input",
    (_identity, lease) => scope.captureSequence(lease),
    { tier: "semantic" },
  );
  own(() => {
    dispose();
    installedScopes.delete(environment);
  });
  return scope;
}
