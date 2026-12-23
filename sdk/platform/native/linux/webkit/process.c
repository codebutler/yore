// What only WebKit's processes that run pages know, told to web.c: WebKit loads
// this module (libyore-web-process.so) into them. What a page writes to its
// console; whose a page is, before anything in it is asked for; and the links
// to the app's own pages that the user presses in it. WebKit's embedding half
// has none of the three, and web.c takes them from here for the page they are of.
#include <wpe/webkit-web-process-extension.h>

/// Script beside a page's own, which cannot reach it.
static WebKitScriptWorld *world;
/// The schemes the app answers, as a list in script.
static char *own_schemes;

static void tell(WebKitWebPage *page, const char *what, GVariant *values) {
  webkit_web_page_send_message_to_view(page, webkit_user_message_new(what, values), NULL, NULL, NULL);
}

// The class is marked deprecated with nothing in its place.
G_GNUC_BEGIN_IGNORE_DEPRECATIONS
static void on_console(WebKitWebPage *page, WebKitConsoleMessage *message, gpointer data) {
  (void)data;
  const char *text = webkit_console_message_get_text(message);
  gboolean error = webkit_console_message_get_level(message) == WEBKIT_CONSOLE_MESSAGE_LEVEL_ERROR;
  tell(page, "console", g_variant_new("(bs)", error, text ? text : ""));
}
G_GNUC_END_IGNORE_DEPRECATIONS

/// A page that Back or Forward brings again begins no document: it says whose
/// it is once more. And a link to one of the app's pages, by a press no script
/// can make; in a page of another kind only the app follows it. `apart`: in a
/// new page.
static const char watch[] =
    "addEventListener('pageshow', (e) => { if (e.isTrusted && e.persisted) shown(origin); });"
    "for (const kind of ['click', 'auxclick']) addEventListener(kind, (e) => {"
    "  if (!e.isTrusted || e.defaultPrevented || e.button > 1) return;"
    "  const link = e.composedPath().find((n) => (n.localName === 'a' || n.localName === 'area') && n.href);"
    "  const to = link && URL.parse(link.href);"
    "  if (!to || !own.includes(to.protocol)) return;"
    "  const apart = e.button === 1 || e.ctrlKey || link.target === '_blank';"
    "  const alike = origin.startsWith(to.protocol);"
    "  if (alike && apart) return;"
    "  if (!alike) e.preventDefault();"
    "  pressed(to.href, apart);"
    "})";

static void on_shown(const char *origin, WebKitWebPage *page) {
  tell(page, "document", g_variant_new("(bs)", FALSE, origin));
}

static void on_pressed(const char *address, gboolean apart, WebKitWebPage *page) {
  tell(page, "pressed", g_variant_new("(bs)", apart, address));
}

/// A document begins. A frame in a page is not told of: it is not the page.
static void on_document(WebKitScriptWorld *in, WebKitWebPage *page, WebKitFrame *frame, gpointer data) {
  (void)data;
  if (!webkit_frame_is_main_frame(frame)) return;
  JSCContext *context = webkit_frame_get_js_context_for_script_world(frame, in);
  JSCValue *origin = jsc_context_evaluate(context, "origin", -1);
  char *text = jsc_value_to_string(origin);
  on_shown(text, page);
  g_free(text);
  g_object_unref(origin);
  JSCValue *again = jsc_value_new_function(context, "shown", G_CALLBACK(on_shown), g_object_ref(page), g_object_unref,
                                           G_TYPE_NONE, 1, G_TYPE_STRING);
  jsc_context_set_value(context, "shown", again);
  g_object_unref(again);
  JSCValue *report = jsc_value_new_function(context, "pressed", G_CALLBACK(on_pressed), g_object_ref(page),
                                            g_object_unref, G_TYPE_NONE, 2, G_TYPE_STRING, G_TYPE_BOOLEAN);
  jsc_context_set_value(context, "pressed", report);
  g_object_unref(report);
  char *script = g_strdup_printf("{const own = %s; %s}", own_schemes, watch);
  g_object_unref(jsc_context_evaluate(context, script, -1));
  g_free(script);
  g_object_unref(context);
}

static void on_page(WebKitWebProcessExtension *extension, WebKitWebPage *page, gpointer data) {
  (void)extension, (void)data;
  G_GNUC_BEGIN_IGNORE_DEPRECATIONS
  g_signal_connect(page, "console-message-sent", G_CALLBACK(on_console), NULL);
  G_GNUC_END_IGNORE_DEPRECATIONS
}

/// `data`: the schemes the app answers.
G_MODULE_EXPORT void webkit_web_process_extension_initialize_with_user_data(WebKitWebProcessExtension *extension,
                                                                            GVariant *data) {
  GString *list = g_string_new("[");
  GVariantIter schemes;
  g_variant_iter_init(&schemes, data);
  for (const char *scheme; g_variant_iter_next(&schemes, "&s", &scheme);)
    g_string_append_printf(list, "'%s:',", scheme);
  own_schemes = g_string_free(g_string_append(list, "]"), FALSE);
  world = webkit_script_world_new_with_name("yore-process");
  g_signal_connect(world, "window-object-cleared", G_CALLBACK(on_document), NULL);
  g_signal_connect(extension, "page-created", G_CALLBACK(on_page), NULL);
}
