// Equirectangular. One world unit vertically is one degree of latitude.
// The US editions and saved views made before regions use the 38° parallel.
export const US_PARALLEL = 38;
export function longitudeScale(parallel: number): number {
  // A standard parallel at the pole would collapse every longitude.
  return Math.cos((Math.min(89, Math.abs(parallel)) * Math.PI) / 180);
}
export const US_LONGITUDE_SCALE = longitudeScale(US_PARALLEL);
export function worldX(lon: number, factor = US_LONGITUDE_SCALE): number {
  return lon * factor;
}
export function worldY(lat: number): number {
  return -lat;
}
export function lonLatOfWorld(x: number, y: number, factor = US_LONGITUDE_SCALE): [number, number] {
  return [x / factor, -y];
}
