/**
 * The desktop a program runs on: how big it is.
 *
 * @example
 * ```wren
 * import "system/screen" for Screen
 * System.print(Screen.width() >= 0) //> true
 * ```
 *
 * @wren-service
 */

import { viewport } from "../platform/viewport.ts";

/**
 * The desktop's width, in pixels.
 *
 * @example
 * ```wren
 * import "system/screen" for Screen
 * var wide = Screen.width() > 1200
 * System.print(wide is Bool) //> true
 * ```
 */
export function width(): number {
  return viewport().width;
}

/**
 * The desktop's height, in pixels.
 *
 * @example
 * ```wren
 * import "system/screen" for Screen
 * System.print(Screen.height() >= 0) //> true
 * ```
 */
export function height(): number {
  return viewport().height;
}
