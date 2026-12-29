// How many relays answer, for whoever may not load YoreNet to ask: none do
// while nothing else has.
let read = () => 0;

export const relayCount = (): number => read();

/** The fabric says how to ask it, once it is loaded. */
export function countRelaysWith(count: () => number): void {
  read = count;
}
