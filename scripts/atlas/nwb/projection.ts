// Inverse Rijksdriehoek polynomial around Amersfoort. Inputs are EPSG:28992
// metres. The correction terms are arcseconds relative to the WGS84 origin.
export function rdToWgs84(x: number, y: number): [number, number] {
  const a = (x - 155000) * 1e-5;
  const b = (y - 463000) * 1e-5;
  const lat =
    3235.65389 * b -
    32.58297 * a * a -
    0.2475 * b * b -
    0.84978 * a * a * b -
    0.0655 * b ** 3 -
    0.01709 * a * a * b * b -
    0.00738 * a +
    0.0053 * a ** 4 -
    0.00039 * a * a * b ** 3 +
    0.00033 * a ** 4 * b -
    0.00012 * a * b;
  const lon =
    5260.52916 * a +
    105.94684 * a * b +
    2.45656 * a * b * b -
    0.81885 * a ** 3 +
    0.05594 * a * b ** 3 -
    0.05607 * a ** 3 * b +
    0.01199 * b -
    0.00256 * a ** 3 * b * b +
    0.00128 * a * b ** 4 +
    0.00022 * b * b -
    0.00022 * a * a +
    0.00026 * a ** 5;
  return [5.38720621 + lon / 3600, 52.1551744 + lat / 3600];
}
