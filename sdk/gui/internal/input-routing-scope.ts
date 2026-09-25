import type { KeyInput } from "../../platform/keyboard.ts";
import type { WidgetEventResponse } from "../../platform/renderer/types.ts";
import { FocusScope, type FocusOwner } from "./focus-scope.ts";
import { keyDbg } from "../../platform/tab-routing-debug.ts";

export interface RootKeyRoute {
  readonly alive: () => boolean;
  readonly captureRoute: (id: FocusOwner<RootKeyRoute>["id"]) => () => boolean;
  readonly focusLost: (id: FocusOwner<RootKeyRoute>["id"]) => void;
  readonly focusGained: (id: FocusOwner<RootKeyRoute>["id"]) => void;
  readonly ownsFocus: (id: FocusOwner<RootKeyRoute>["id"]) => boolean;
  readonly focusEligible: (id: FocusOwner<RootKeyRoute>["id"]) => boolean;
  readonly localKeyContext?: (id: FocusOwner<RootKeyRoute>["id"], input: KeyInput) => boolean;
  readonly publicKey: (id: FocusOwner<RootKeyRoute>["id"], input: KeyInput) => WidgetEventResponse;
  readonly shortcut: (input: KeyInput) => WidgetEventResponse;
  readonly rendererDefault: (
    id: FocusOwner<RootKeyRoute>["id"],
    input: KeyInput,
    response: WidgetEventResponse,
    shortcutConsumed: boolean,
  ) => KeyRoutingResult;
  readonly noFocusDefault: (input: KeyInput, response: WidgetEventResponse) => KeyRoutingResult;
}

export interface KeyRoutingResult {
  readonly handled: boolean;
  readonly response: WidgetEventResponse;
  readonly nativeDefault: "allow" | "suppress";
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

/** One environment keyboard route: focused public event, selected group-lead
 * shortcut, then the focused renderer's closed legacy default. */
export class InputRoutingScope {
  readonly focus = new FocusScope<RootKeyRoute>();
  #lead: RootKeyRoute | null = null;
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

  selectLead(root: RootKeyRoute, selected = true): void {
    if (selected) {
      if (root.alive()) this.#lead = root;
    } else if (this.#lead === root) this.#lead = null;
  }

  selectLeadIfNone(root: RootKeyRoute): void {
    if (!this.#lead && root.alive()) this.#lead = root;
  }

  dispatch(input: KeyInput): KeyRoutingResult {
    const owner = this.focus.current();
    const routedInput =
      owner && owner.root.localKeyContext?.(owner.id, input)
        ? { ...input, inLocalControl: true }
        : input;
    const capturedRoute = owner?.root.captureRoute(owner.id);
    let response: WidgetEventResponse = { type: "ignored" };
    const current = (): boolean =>
      this.focus.current()?.root === owner?.root &&
      this.focus.current()?.id === owner?.id &&
      Boolean(owner?.root.alive() && owner.root.ownsFocus(owner.id));
    const routeCurrent = (): boolean => current() && Boolean(capturedRoute?.());
    if (owner && routeCurrent()) response = owner.root.publicKey(owner.id, routedInput);
    if (owner && !routeCurrent())
      return {
        handled: response.type !== "ignored",
        response,
        nativeDefault: "suppress",
      };
    const shortcutResponse =
      response.type === "ignored" && routedInput.kind === "down" && this.#lead?.alive()
        ? this.#lead.shortcut(routedInput)
        : ({ type: "ignored" } as const);
    response = mergeResponse(response, shortcutResponse);
    if (!owner && suppressesDefault(shortcutResponse))
      return { handled: true, response, nativeDefault: "suppress" };
    if (owner && !routeCurrent())
      return {
        handled: response.type !== "ignored",
        response,
        nativeDefault: "suppress",
      };
    if (!owner) {
      if (this.#lead?.alive()) return this.#lead.noFocusDefault(routedInput, response);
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
      suppressesDefault(shortcutResponse),
    );
    response = mergeResponse(response, defaultResult.response);
    return {
      handled: defaultResult.handled || response.type !== "ignored",
      response,
      nativeDefault:
        defaultResult.nativeDefault === "suppress" || suppressesDefault(response)
          ? "suppress"
          : "allow",
    };
  }

  remove(root: RootKeyRoute): void {
    this.focus.removeRoot(root);
    if (this.#lead === root) this.#lead = null;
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
  };
}

const environmentScopes = new WeakMap<object, InputRoutingScope>();
const installedScopes = new WeakSet<object>();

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
  register: (
    name: string,
    handler: (input: KeyInput) => boolean | void,
    options?: { readonly tier?: "global" | "semantic" | "transient" },
  ) => () => void,
  own: (dispose: () => void) => void,
): InputRoutingScope {
  const scope = inputRoutingScopeFor(environment);
  if (installedScopes.has(environment)) return scope;
  installedScopes.add(environment);
  const dispose = register(
    "semantic-widget-input",
    (input) => {
      const routed = scope.dispatch(input);
      keyDbg("broker", routeTrace(input, routed));
      if (routed.nativeDefault === "suppress") input.preventDefault();
      if (routed.response.type === "stop-propagation") input.stopPropagation?.();
      if (routed.response.type === "consume") input.consume();
      return;
    },
    { tier: "semantic" },
  );
  own(() => {
    dispose();
    installedScopes.delete(environment);
  });
  return scope;
}
