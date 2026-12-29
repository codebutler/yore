// A page process that has been taken over, for linux-web.ts: WebKit loads this
// beside process.c, and it does what no page can. An address with "?lie=" is
// asked for as what follows it, a page with "claim=" in its address says that it
// is what follows that, and one with "press=" that the user pressed a link to it.
#include <string.h>
#include <wpe/webkit-web-process-extension.h>

static gboolean on_send(WebKitWebPage *page, WebKitURIRequest *request, WebKitURIResponse *before, gpointer data) {
  (void)page, (void)before, (void)data;
  const char *lie = strstr(webkit_uri_request_get_uri(request), "?lie=");
  if (lie) {
    char *address = g_uri_unescape_string(lie + 5, NULL);
    webkit_uri_request_set_uri(request, address);
    g_free(address);
  }
  return FALSE;
}

static void on_document(WebKitWebPage *page, gpointer data) {
  (void)data;
  static const char *const says[][2] = {{"claim=", "document"}, {"press=", "pressed"}};
  for (int i = 0; i < 2; i++) {
    const char *found = strstr(webkit_web_page_get_uri(page), says[i][0]);
    if (!found) continue;
    char *what = g_uri_unescape_string(found + strlen(says[i][0]), NULL);
    webkit_web_page_send_message_to_view(
        page, webkit_user_message_new(says[i][1], g_variant_new("(bs)", FALSE, what)), NULL, NULL, NULL);
    g_free(what);
  }
}

static void on_page(WebKitWebProcessExtension *extension, WebKitWebPage *page, gpointer data) {
  (void)extension, (void)data;
  g_signal_connect(page, "send-request", G_CALLBACK(on_send), NULL);
  g_signal_connect(page, "document-loaded", G_CALLBACK(on_document), NULL);
}

G_MODULE_EXPORT void webkit_web_process_extension_initialize(WebKitWebProcessExtension *extension) {
  g_signal_connect(extension, "page-created", G_CALLBACK(on_page), NULL);
}
