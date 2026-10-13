// Physical nodes such as a backdrop are peers of a retained Window, rather
// than descendants of its frame. Their input belongs to that exact frame.
const owners = new WeakMap<Element, { readonly owner: Element }>();

export function bindDomInputOwner(element: Element, owner: Element): () => void {
  const record = { owner };
  owners.set(element, record);
  return () => {
    if (owners.get(element) === record) owners.delete(element);
  };
}

export function domInputOwner(element: Element): Element {
  return owners.get(element)?.owner ?? element;
}
