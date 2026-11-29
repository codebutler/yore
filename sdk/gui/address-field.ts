// address-field.ts — the toolkit's AddressField, a Wren module of its own
// ("gui/address-field") so a program that does not use it does not compile
// it. TypeScript imports it from toolkit.ts, which re-exports this file.

/**
 * An address bar: an address as clickable breadcrumbs that turn into a text field to type another, with completions under it.
 *
 * Filer's path and Surf's web address are both one.
 *
 * @example
 * ```wren
 * import "gui/address-field" for AddressField
 * import "system/files" for Files
 * var where = AddressField.new()
 * where.value = Files.folder("documents")
 * System.print(where.crumbs.count) //> 3
 * ```
 *
 * @example
 * ```ts
 * import { AddressField } from "../../sdk/gui/toolkit.ts";
 * import { folder } from "../../sdk/system/files.ts";
 * const where = new AddressField().value(folder("documents"));
 * ```
 *
 * @wren-service
 */
export {
  AddressField,
  type AddressCompletion,
  type AddressCrumb,
  type AddressFieldOptions,
} from "./internal/widgets/address-field.ts";
