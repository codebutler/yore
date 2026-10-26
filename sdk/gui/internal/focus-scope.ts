import type { WidgetId } from "../../platform/renderer/types.ts";
import { signal } from "../../std/signal.ts";

export interface FocusOwner<TRoot = object> {
  readonly root: TRoot;
  readonly id: WidgetId;
}

export type FocusChange<TRoot = object> = {
  readonly previous: FocusOwner<TRoot> | null;
  readonly current: FocusOwner<TRoot> | null;
  readonly requested: FocusOwner<TRoot> | null;
};

export interface FocusRequest<TRoot = object> {
  readonly token: number;
  readonly owner: FocusOwner<TRoot> | null;
}

export interface FocusReceipt<TRoot = object> {
  readonly owner: FocusOwner<TRoot> | null;
  current(): boolean;
}

/** Environment-shared semantic focus. Requests do not become routing state
 * until a host observation confirms the outcome. */
export class FocusScope<TRoot extends object = object> {
  #current: FocusOwner<TRoot> | null = null;
  #requested: FocusOwner<TRoot> | null = null;
  #requestToken = 0;
  #activeRequestToken: number | null = null;
  #ownershipRevision = 0;
  readonly #changes = signal(0);

  current(): FocusOwner<TRoot> | null {
    return this.#current;
  }

  /** `current()` as a reactive read: a computed or effect that calls it
   *  runs again whenever the confirmed focus owner changes. */
  watchCurrent(): FocusOwner<TRoot> | null {
    this.#changes.get();
    return this.#current;
  }

  requested(): FocusOwner<TRoot> | null {
    return this.#requested;
  }

  /** Exact confirmed-focus acquisition, including confirmed absence. */
  capture(): FocusReceipt<TRoot> {
    const owner = this.#current;
    const revision = this.#ownershipRevision;
    return Object.freeze({
      owner,
      current: () =>
        revision === this.#ownershipRevision && this.#sameNullable(this.#current, owner),
    });
  }

  request(owner: FocusOwner<TRoot> | null): FocusRequest<TRoot> {
    this.#requested = owner;
    this.#activeRequestToken = ++this.#requestToken;
    return { token: this.#activeRequestToken, owner };
  }

  resolve(request: FocusRequest<TRoot>, confirmed: boolean): FocusChange<TRoot> {
    const previous = this.#current;
    if (request.token !== this.#activeRequestToken) return this.#change(previous);
    this.#activeRequestToken = null;
    this.#requested = null;
    if (confirmed) this.#setCurrent(request.owner);
    return this.#change(previous);
  }

  observe(owner: FocusOwner<TRoot>, focused: boolean): FocusChange<TRoot> {
    const previous = this.#current;
    if (!focused && !this.#same(this.#current, owner) && !this.#same(this.#requested, owner))
      return this.#change(previous);
    if (focused) {
      this.#activeRequestToken = null;
      this.#requested = null;
      this.#setCurrent(owner);
    } else {
      if (this.#same(this.#current, owner)) this.#setCurrent(null);
      if (this.#same(this.#requested, owner)) {
        this.#requested = null;
        this.#activeRequestToken = null;
      }
    }
    return this.#change(previous);
  }

  removeRoot(root: TRoot): FocusChange<TRoot> {
    const previous = this.#current;
    if (this.#current?.root === root) this.#setCurrent(null);
    if (this.#requested?.root === root) {
      this.#requested = null;
      this.#requestToken++;
      this.#activeRequestToken = null;
    }
    return this.#change(previous);
  }

  #same(left: FocusOwner<TRoot> | null, right: FocusOwner<TRoot>): boolean {
    return left?.root === right.root && left.id === right.id;
  }

  #sameNullable(left: FocusOwner<TRoot> | null, right: FocusOwner<TRoot> | null): boolean {
    return left === null ? right === null : right !== null && this.#same(left, right);
  }

  #setCurrent(owner: FocusOwner<TRoot> | null): void {
    if (this.#sameNullable(this.#current, owner)) return;
    this.#current = owner;
    this.#ownershipRevision++;
    this.#changes.set(this.#ownershipRevision);
  }

  #change(previous: FocusOwner<TRoot> | null): FocusChange<TRoot> {
    return { previous, current: this.#current, requested: this.#requested };
  }
}
