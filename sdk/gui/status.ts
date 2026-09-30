// status.ts — the toolkit's Status widgets, a Wren module of their own
// ("gui/status") so a program that does not use them does not compile them.
// TypeScript imports them from toolkit.ts, which re-exports this file.

/**
 * Small status displays: `Badge`, `Dot`, `Notice`, `EmptyState`, `StatTile`, `Throbber` and `ShareStatus` — the Toolbox's Status group.
 *
 * They are widgets like any other (`gui/toolkit`'s `Widget` is their base);
 * this module only groups them.
 *
 * @example
 * ```wren
 * import "gui/status" for Badge
 * var unread = Badge.new("3")
 * ```
 *
 * @example
 * ```ts
 * import { Badge } from "../../sdk/gui/toolkit.ts";
 * const unread = new Badge("3");
 * ```
 *
 * @wren-service
 */
export { Throbber } from "./internal/widgets/throbber.ts";
export { StatTile } from "./internal/widgets/stat-tile.ts";
export { Notice } from "./internal/widgets/notice.ts";
export { Badge } from "./internal/widgets/badge.ts";
export { Dot } from "./internal/widgets/dot.ts";
export { ShareStatus, type ShareStatusInfo } from "./internal/widgets/share-status.ts";
export { EmptyState, type EmptyStateVariant } from "./internal/widgets/empty-state.ts";
