// What a page writes to its console, sent to the app: WebKit loads this module
// (libyore-web-console.so) into the processes that run pages, and web.c hears
// the messages. WebKit's embedding half has no such signal of its own.
#include <wpe/webkit-web-process-extension.h>

// The class is marked deprecated with nothing in its place.
G_GNUC_BEGIN_IGNORE_DEPRECATIONS

static void on_message(WebKitWebPage *page, WebKitConsoleMessage *message, gpointer data) {
  (void)data;
  const char *text = webkit_console_message_get_text(message);
  gboolean error = webkit_console_message_get_level(message) == WEBKIT_CONSOLE_MESSAGE_LEVEL_ERROR;
  webkit_web_page_send_message_to_view(
      page, webkit_user_message_new("console", g_variant_new("(bs)", error, text ? text : "")), NULL, NULL,
      NULL);
}

static void on_page(WebKitWebProcessExtension *extension, WebKitWebPage *page, gpointer data) {
  (void)extension, (void)data;
  g_signal_connect(page, "console-message-sent", G_CALLBACK(on_message), NULL);
}

G_MODULE_EXPORT void webkit_web_process_extension_initialize(WebKitWebProcessExtension *extension) {
  g_signal_connect(extension, "page-created", G_CALLBACK(on_page), NULL);
}

G_GNUC_END_IGNORE_DEPRECATIONS
