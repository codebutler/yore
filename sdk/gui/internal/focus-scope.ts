import type { WidgetId } from "../../platform/renderer/types.ts";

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

/** Environment-shared semantic focus. Requests do not become routing state
 * until a host observation confirms the outcome. */
export class FocusScope<TRoot extends object = object> {
  #current: FocusOwner<TRoot> | null = null;
  #requested: FocusOwner<TRoot> | null = null;
  #requestToken = 0;
  #activeRequestToken: number | null = null;

  current(): FocusOwner<TRoot> | null {
    return this.#current;
  }

  requested(): FocusOwner<TRoot> | null {
    return this.#requested;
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
    if (confirmed) this.#current = request.owner;
    return this.#change(previous);
  }

  observe(owner: FocusOwner<TRoot>, focused: boolean): FocusChange<TRoot> {
    const previous = this.#current;
    if (!focused && !this.#same(this.#current, owner) && !this.#same(this.#requested, owner))
      return this.#change(previous);
    if (focused) {
      this.#activeRequestToken = null;
      this.#requested = null;
      this.#current = owner;
    } else {
      if (this.#same(this.#current, owner)) this.#current = null;
      if (this.#same(this.#requested, owner)) {
        this.#requested = null;
        this.#activeRequestToken = null;
      }
    }
    return this.#change(previous);
  }

  removeRoot(root: TRoot): FocusChange<TRoot> {
    const previous = this.#current;
    if (this.#current?.root === root) this.#current = null;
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

  #change(previous: FocusOwner<TRoot> | null): FocusChange<TRoot> {
    return { previous, current: this.#current, requested: this.#requested };
  }
}
