// Stop-list logic for Atlas. Pure and headless (bun-tested); it runs in the
// routing worker where it needs the network.

/**
 * A good visiting order for `n` stops from a pairwise cost matrix
 * (`dist[i * n + j]`, directed): nearest-neighbour from the first stop, then
 * 2-opt improvement. The first and last stops stay where they are (the trip
 * starts and ends where the user said); only the ones between move. Returns
 * the order as indexes into the input, `[0, …, n - 1]` when nothing improves.
 */
export function optimizeOrder(dist: ArrayLike<number>, n: number): number[] {
  const order = Array.from({ length: n }, (_, i) => i);
  if (n <= 3) return order;
  // An unreachable pair is very far, not infinite, so sums still compare.
  const d = (a: number, b: number): number => {
    const x = dist[a * n + b]!;
    return Number.isFinite(x) ? x : 1e12;
  };

  // Nearest neighbour over the interior stops, from the first.
  const rest = new Set(order.slice(1, n - 1));
  const seq = [0];
  while (rest.size) {
    const from = seq[seq.length - 1]!;
    let best = -1;
    let bestD = Infinity;
    for (const c of rest) {
      const x = d(from, c);
      if (x < bestD) {
        bestD = x;
        best = c;
      }
    }
    seq.push(best);
    rest.delete(best);
  }
  seq.push(n - 1);

  const cost = (s: number[]): number => {
    let t = 0;
    for (let i = 1; i < s.length; i++) t += d(s[i - 1]!, s[i]!);
    return t;
  };
  // 2-opt: reverse an interior run while that shortens the (directed) tour.
  let improved = true;
  let current = cost(seq);
  while (improved) {
    improved = false;
    for (let i = 1; i < n - 2; i++) {
      for (let j = i + 1; j < n - 1; j++) {
        const cand = seq.slice(0, i).concat(seq.slice(i, j + 1).reverse(), seq.slice(j + 1));
        const c = cost(cand);
        if (c < current - 1e-9) {
          seq.splice(0, n, ...cand);
          current = c;
          improved = true;
        }
      }
    }
  }
  // Never worse than the input order.
  return cost(order) <= current ? order : seq;
}
