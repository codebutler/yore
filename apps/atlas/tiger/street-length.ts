// street-length.ts — the deterministic street length and cell quantization.
//
// A chain's length must come out the same in the builder and in every
// reader, on every engine. `Math.sin`/`cos`/`asin` are not specified to the
// last bit, so this uses only + − × ÷ and `Math.sqrt` (correctly rounded):
// an equirectangular segment with a polynomial cosine. Points are
// [lon, lat] in integer microdegrees, as `chainCm` takes them.

/** Store precision, microdegrees. */
export const STREET_Q = 20;

/** The cell a microdegree value falls in. */
export function quantCell(micro: number): number {
  return Math.floor(micro / STREET_Q);
}

/** A cell's centre, microdegrees (at most 10 µdeg from any point in it). */
export function cellMicro(cell: number): number {
  return cell * STREET_Q + STREET_Q / 2;
}

/**
 * Even Taylor polynomial of cos through x¹⁴, Horner on x². Truncation error
 * is under 1e-10 for |x| ≤ 1.6 (about 2e-12 at Alaska's latitudes).
 */
export function cosPoly(rad: number): number {
  const x2 = rad * rad;
  return (
    1 +
    x2 *
      (-1 / 2 +
        x2 *
          (1 / 24 +
            x2 *
              (-1 / 720 +
                x2 *
                  (1 / 40320 +
                    x2 * (-1 / 3628800 + x2 * (1 / 479001600 + x2 * (-1 / 87178291200)))))))
  );
}

const R = 6_371_008.8;
const RAD = Math.PI / 180e6;

/** Length in metres of a [lon, lat] µdeg polyline. */
export function streetMeters(pts: [number, number][]): number {
  let m = 0;
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1];
    const b = pts[k];
    if (a === undefined || b === undefined) throw new RangeError("streetMeters: point is missing");
    const dPhi = (b[1] - a[1]) * RAD;
    const dLam = (b[0] - a[0]) * RAD;
    const c = cosPoly(((a[1] + b[1]) / 2) * RAD);
    const e = dLam * c;
    m += R * Math.sqrt(dPhi * dPhi + e * e);
  }
  return m;
}

/** Integer centimetres, the unit the router costs a road in. */
export function streetCm(pts: [number, number][]): number {
  return Math.round(streetMeters(pts) * 100);
}
