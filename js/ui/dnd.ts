// Shared drag-and-drop MIME contracts — renderer-neutral string constants used
// across the inert layer (widgets) AND the compartments (chrome/apps), so a
// drag SOURCE and a drop TARGET in different surfaces agree on the data format
// without duplicating the magic string. These are part of the DnD contract, not
// a DOM detail: the renderer projects a native DataTransfer into a DragPayload,
// and both sides key their data by these MIME types.

/**
 * Internal VFS-path drag payload: a `"\n"`-joined list of absolute VFS paths
 * (one per dragged item, so multi-select drags carry every path). Written by a
 * drag source (a desktop icon, a folder tile) and read by a drop target (a
 * folder, the Trash, the desktop background) to move the referenced files.
 */
export const DRAG_PATH_MIME = "application/x-cb-path";
