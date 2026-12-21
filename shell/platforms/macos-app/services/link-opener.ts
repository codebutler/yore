// Where a clicked link goes (a Link, a link in styled text): a web address
// opens in the Mac's browser, any other address through the URL registry —
// the app that claims its scheme, or an alert that none does. Given to an
// app whose code makes links.

import { setLinkOpener } from "../../../../sdk/platform/link-opener.ts";
import { dispatchUrl } from "../../../../sdk/system/urls.ts";
import { unavailable } from "../../unavailable.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindLinkOpener: SingleAppBinding = ({ platform, platformName }) => {
  const report = (error: unknown) => {
    console.warn("[macos-app] could not open the link:", error);
  };
  setLinkOpener((href) => {
    if (/^https?:/i.test(href)) {
      if (!platform.openHttp) unavailable("Opening web pages", platformName);
      platform.openHttp(href).catch(report);
    } else dispatchUrl(href).catch(report);
  });
  return () => {
    setLinkOpener(null);
  };
};
export default bindLinkOpener;
