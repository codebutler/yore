// A page process that has been taken over, for linux-web.ts: WebKit loads this
// beside process.c, and it does what no page can. An address with "?lie=" is
// asked for as what follows it, and a page with "claim=" in its address says
// that it is what follows that.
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
  const char *claim = strstr(webkit_web_page_get_uri(page), "claim=");
  if (!claim) return;
  char *origin = g_uri_unescape_string(claim + 6, NULL);
  webkit_web_page_send_message_to_view(
      page, webkit_user_message_new("document", g_variant_new("(bs)", FALSE, origin)), NULL, NULL, NULL);
  g_free(origin);
}

static void on_page(WebKitWebProcessExtension *extension, WebKitWebPage *page, gpointer data) {
  (void)extension, (void)data;
  g_signal_connect(page, "send-request", G_CALLBACK(on_send), NULL);
  g_signal_connect(page, "document-loaded", G_CALLBACK(on_document), NULL);
}

G_MODULE_EXPORT void webkit_web_process_extension_initialize(WebKitWebProcessExtension *extension) {
  g_signal_connect(extension, "page-created", G_CALLBACK(on_page), NULL);
}
