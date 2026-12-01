// VPF faces can divide one built-up area at tile edges and along waterways.
// Group overlapping same-name label extents, keeping distant namesakes.
type Box = [number, number, number, number];

export class BuiltUpPlaces {
  readonly #groups = new Map<string, Box[]>();

  add(name: string, bounds: Box): void {
    const list = this.#groups.get(name) ?? [];
    let [w, s, e, n] = bounds;
    for (let i = 0; i < list.length; ) {
      const b = list[i];
      if (!b || w > b[2] || e < b[0] || s > b[3] || n < b[1]) {
        i++;
        continue;
      }
      w = Math.min(w, b[0]);
      s = Math.min(s, b[1]);
      e = Math.max(e, b[2]);
      n = Math.max(n, b[3]);
      list.splice(i, 1);
      i = 0;
    }
    list.push([w, s, e, n]);
    this.#groups.set(name, list);
  }

  labels() {
    return [...this.#groups]
      .flatMap(([name, boxes]) =>
        boxes.map(([w, s, e, n]) => {
          const lon = (w + e) / 2,
            lat = (s + n) / 2;
          return {
            name,
            lon,
            lat,
            pop: 0,
            weight: (e - w) * (n - s) * Math.cos((lat * Math.PI) / 180),
          };
        }),
      )
      .sort((a, b) => b.weight - a.weight);
  }
}
