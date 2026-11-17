// N-API operations retain their original receiver; results remain unknown
// until the concrete addon boundary validates its actual protocol.
/** @param {unknown} value
 * @param {string} name */
export function nativeObject(value, name) {
  if (typeof value !== "object" || value === null) throw new TypeError(`${name} must be an object`);
  return value;
}
/** @param {object} receiver
 * @param {string} name
 * @param {unknown[]} args
 * @returns {unknown} */
export function callNativeMethod(receiver, name, args) {
  /** @type {unknown} */
  const fn = Reflect.get(receiver, name);
  if (typeof fn !== "function") throw new TypeError(`Native addon has no ${name} operation`);
  return Reflect.apply(fn, receiver, args);
}
