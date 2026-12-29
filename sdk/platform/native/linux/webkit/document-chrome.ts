// The desktop's colours and scroll bars for a document of the app's own, as
// the browser's WebView gives them.
import { preferences } from "../../../preferences.ts";
import { withDesktopWebChrome } from "../../../renderer/dom/web-view-document.ts";
import { webThemeCss } from "../../../vendors/gecko-web-theme.ts";

export function withDocumentChrome(html: string): string {
  const { colorScheme, accent } = preferences().read();
  return withDesktopWebChrome(html, webThemeCss(colorScheme, accent));
}
