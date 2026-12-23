// Which web addresses are Yore's own links (`toExternalLink` in ../../urls.ts):
// the base says who made one, so only these are read for the URL inside.
import { portableLinkBase } from "../../../platform/portable-link-base.ts";

/** Links made on the production site and in the native apps open here too: on a
 *  preview or a local copy, whose own base is another. */
const PRODUCTION_LINK_BASE = "https://yore.computer/";

/** Whether `url` is a link this deployment or the production site made, not a
 *  stranger's address with a `#link=` of its own. */
export function isOwnLink(url: URL): boolean {
  if (!url.hash.startsWith("#link=")) return false;
  const base = new URL(url);
  base.hash = "";
  return base.href === portableLinkBase() || base.href === PRODUCTION_LINK_BASE;
}
