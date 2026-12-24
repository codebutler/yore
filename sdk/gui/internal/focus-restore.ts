// Focus preservation for takeover surfaces (the screensaver): a logical
// token naming the semantic focus owner, restored by asking that root's
// renderer to focus it again. No native element is held, so every renderer
// restores the same way.

import type { UiEnvironment } from "../../platform/ui-environment.ts";
import type { WidgetNode } from "../widget-kernel.ts";
import type { FocusOwner } from "./focus-scope.ts";
import { inputRoutingScopeFor, type RootKeyRoute } from "./input-routing-scope.ts";

export interface FocusRestoreToken {
  readonly kind: "focus-restore";
}

const owners = new WeakMap<FocusRestoreToken, FocusOwner<RootKeyRoute>>();

/** Capture the widget that holds focus in `environment`, or null when none does. */
export function captureFocus(environment: UiEnvironment): FocusRestoreToken | null {
  const owner = inputRoutingScopeFor(environment).focus.current();
  if (!owner) return null;
  const token: FocusRestoreToken = Object.freeze({ kind: "focus-restore" });
  owners.set(token, owner);
  return token;
}

/** Whether something outside `node` holds the focus. Nothing holding it is no. */
export function focusOutside(environment: UiEnvironment, node: WidgetNode): boolean {
  const owner = inputRoutingScopeFor(environment).focus.current();
  if (!owner) return false;
  const holds = (at: WidgetNode): boolean => at.id === owner.id || at.childNodes.some(holds);
  return !holds(node);
}

/** Focus the captured widget again, when it is still mounted and focusable. */
export function restoreFocus(token: FocusRestoreToken | null): void {
  if (!token) return;
  const owner = owners.get(token);
  owners.delete(token);
  if (!owner || !owner.root.alive() || !owner.root.focusEligible(owner.id)) return;
  owner.root.restoreFocus(owner.id);
}
