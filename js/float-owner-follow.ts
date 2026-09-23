/** What a floating tool window does when its owner's visibility is read. */
export type FloatOwnerFollow = "idle" | "hide" | "show" | "show-and-restore-owner";

/** `focus` is false for a float reopened from a saved layout: the first show
 *  must hand focus back to the owner. A float the user just asked for uses
 *  true, so that first show keeps the focus it took. Later shows are the
 *  owner coming back from hidden; those raise the float and then the owner. */
export function floatOwnerFollow(first: boolean, away: boolean, focus: boolean): FloatOwnerFollow {
  if (away) return first ? "idle" : "hide";
  if (!first || !focus) return "show-and-restore-owner";
  return "show";
}
