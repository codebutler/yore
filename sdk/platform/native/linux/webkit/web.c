// Web pages inside a Yore window (libyore-web.so, read by engine.ts): WPE
// WebKit, on a WPE platform of our own that shows nothing itself. Its pictures
// are handed to the app, and the app's input is handed to it.
//
// WebKit's own processes load, run and draw the pages. What is here is its
// embedding half, on a thread of its own with the GLib loop it needs: nothing
// in the app waits for it. The app posts commands (yore_web_send) and reads
// events (yore_web_next) whenever `wake` was called.
//
// A page draws its next picture once the last one was shown
// (yore_web_frame_shown), so a page nobody looks at stands still.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <glib.h>
#include <pthread.h>
#include <stdint.h>
#include <string.h>
#include <unistd.h>
#include <wpe/webkit.h>
#include <wpe/wpe-platform.h>

#define API __attribute__((visibility("default")))

// engine.ts has the same numbers.
enum Event {
  EV_FRAME = 1,     // a picture waits
  EV_TITLE,         // title
  EV_LOCATION,      // address it has come to; n0: back is possible, n1: forward is, n2: pages behind it, n3: it is a file's
  EV_LOAD,          // address; n0: started 0, redirected 1, committed 2, finished 3
  EV_PROGRESS,      // n0: 0 to 1
  EV_FAILED,        // address, why; n0: enum Failed
  EV_CURSOR,        // the cursor's CSS name
  EV_NEW_WINDOW,    // address; n0: the page made for it, or 0
  EV_CONSOLE,       // text; n0: an error
  EV_ASK,           // n0: the question's number, n1: enum Ask, and its fields
  EV_ASK_OVER,      // n0: the question's number; nobody waits for its answer
  EV_CONTEXT_MENU,  // link, link's text, image, media, chosen text; n0, n1: where, n2: editable
  EV_TEXT_INPUT,    // n0: typing goes somewhere, n1: enum WPEInputPurpose, n2..n5: the caret
  EV_COPIED,        // text put on the clipboard
  EV_EVALUATED,     // the result or why not; n0: the request's number, n1: it worked
  EV_REQUEST,       // address, method, headers, whose the page that is there is, then the body;
                    // n0: the request's number, n1: bytes before the body, n2: it is for the next page itself
  EV_DOWNLOADED,    // path, why not, and where it is when it is to replace the file there
  EV_GONE,          // the page's process ended; n0: enum WebKitWebProcessTerminationReason
  EV_FULLSCREEN,    // n0: an element covers the page
  EV_CLOSED,        // the page closed its window
  EV_MESSAGE,       // what the bridge sent, as JSON
  EV_OUTSIDE,       // a link for another program: its address
};

enum Failed {
  FAILED_LOAD,      // it did not load
  FAILED_IDENTITY,  // its server's identity is in doubt
  FAILED_SENT,      // a web page's redirect led to one of the app's own
};

enum Ask {
  ASK_ALERT = 1,   // message
  ASK_CONFIRM,     // message
  ASK_PROMPT,      // message, first text
  ASK_LEAVE,       // message
  ASK_PASSWORD,    // host, realm; n2: the last answer was refused
  ASK_FILES,       // accepted types, one a line; n2: more than one
  ASK_PERMISSION,  // for what
  ASK_MENU,        // n2..n5: the control; a field an item: flags, a tab, its label
  ASK_SAVE,        // suggested name, address, type
};

enum Command {
  DO_OPEN = 1,       // n: width, height, scale, enum Flag; its content policy, its bridge
  DO_CLOSE,
  DO_LOAD,           // address
  DO_RELOAD,         // n0: past the cache
  DO_STOP,
  DO_BACK,
  DO_FORWARD,
  DO_RESIZE,         // n: width, height, scale
  DO_SHOW,           // n0: whether the page is looked at
  DO_FOCUS,          // n0
  DO_POINTER,        // n: down 1, up 2, move 3, enter 4, leave 5; x, y, button, modifiers
  DO_SCROLL,         // n: x, y, dx, dy, modifiers, precise, stop
  DO_KEY,            // n: down, keycode, keyval, modifiers
  DO_COMMIT,         // text typed by other means than keys
  DO_PREEDIT,        // text being composed; n0: the caret, in characters; n1, n2: the clause
  DO_EDIT,           // a WebKit editing command
  DO_PASTE,          // text: it is what the clipboard holds, then pasted
  DO_EVALUATE,       // script; n0: the request's number, n1: beside the bridge, not in the page's own world
  DO_ANSWER,         // n0: the question's number, n1: yes, no, or a menu's item; fields
  DO_RESPOND,        // n0: the request's number, n1: status, n2: bytes before the body; type, headers, body
  DO_DOWNLOAD,       // address
  DO_THEME,          // n: dark, reduced motion
  DO_HTML,           // text, the address relative ones start from, the address it stands for or ""
  DO_BACKGROUND,     // n: red, green, blue, alpha, 0 to 1
};

enum Flag {
  // What the page keeps is its own, and goes with it.
  FLAG_PRIVATE = 1,
  // The page's own scripts do not run (the bridge does).
  FLAG_NO_SCRIPTS = 2,
  // It is content inside a window of the app: the app decides about links, and it opens no pages.
  FLAG_CONTENT = 4,
  // It asks no computer for anything, whatever is in it.
  FLAG_OFFLINE = 8,
};

#define NUMBERS 8

typedef struct {
  uint32_t kind, view;
  double n[NUMBERS];
  GByteArray *text;
} Message;

typedef struct {
  uint32_t id;
  WebKitWebView *web;
  WPEView *wpe;
  WPEToplevel *toplevel;
  int flags;
  bool leaving;    // a page was asked for and has not come yet
  guint location;  // the idle call that tells a new address
  char *origin;    // whose the page that is there is, as its process says; NULL until it does
  char *place;     // where among the app's own addresses it is, as is known here; NULL: at none
  GHashTable *been; // the app's own addresses it was at, each with the place whose rights it had there
  char *missing;   // the address that what the app shows stands in for (DO_HTML)
  char *going;     // where the app or the user sent it, until it is asked for
  bool sent;       // the page on its way is one the app or the user sent it to
  char *apart;     // the link of the page's own kind that the user pressed, to open in a new page
  gint64 press;    // when the app last gave it a click or an Enter of the user's; 0 once it counted
} Page;

/// A picture not shown yet, by page, and what changed since the one before.
typedef struct {
  WPEView *view;
  WPEBuffer *buffer;
  WPERectangle damage;
} Picture;

typedef struct {
  enum Ask kind;
  uint32_t view;
  GObject *object;
  WebKitScriptDialog *dialog;
} Question;

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t started = PTHREAD_COND_INITIALIZER;
static GQueue events = G_QUEUE_INIT;
/// Events of which only the newest of a page counts, by `once`; and how many
/// lines for a console wait. Under `lock`.
static GHashTable *newest;
static guint lines;
static bool woken;
static void (*wake)(void);
static int state;  // 0 starting, 1 running, -1 failed
static char *failure;

// Pictures by page, and those the app has taken by number: under `lock`.
static GHashTable *waiting, *taken;
static uint32_t next_picture = 1;

/// Where downloads go that are not complete: under `lock`.
static GHashTable *unfinished;

static GHashTable *pages, *questions, *requests;
static uint32_t next_number = 1;
/// Pages a page opened; the app numbers its own from 1.
static uint32_t next_opened = 1u << 30;
static char **own_schemes;
static WPEDisplay *display;
static WebKitWebContext *context;
static WebKitNetworkSession *session;
static const char *data_folder, *cache_folder;
static WebKitSettings *settings, *settings_no_scripts;
/// How a film looks in a page that has none to play. Null: pages play them.
static WebKitUserStyleSheet *no_media;
/// What is left of players without media is "new Audio()". It makes the tag
/// nobody knows then, as createElement("audio") does.
static WebKitUserScript *no_audio;
static const char no_audio_source[] =
    "Audio = function (src) {"
    "  const sound = document.createElement('audio');"
    "  if (src !== undefined) sound.setAttribute('src', src);"
    "  return sound;"
    "};";
static char *clipboard_text;

/// The bridge is a script of the app's in a world of its own: it sees the
/// page's document, and the page's scripts and policy do not reach it.
static const char bridge_world[] = "yore";

// --- What the app is told ---------------------------------------------------

static Message *message_new(uint32_t kind, uint32_t view) {
  Message *m = g_new0(Message, 1);
  m->kind = kind;
  m->view = view;
  m->text = g_byte_array_new();
  return m;
}

static void message_free(Message *m) {
  g_byte_array_unref(m->text);
  g_free(m);
}

/// Fields end in a zero byte; none has one inside.
static void field(Message *m, const char *text) {
  const char *value = text ? text : "";
  g_byte_array_append(m->text, (const guint8 *)value, strlen(value) + 1);
}

/// A page may talk faster than the app listens: what waits has an end.
#define LINES 1000
#define LINE_BYTES 4096

/// The key of an event that takes the place of the one before it; NULL for one
/// that does not.
static gpointer once(const Message *m) {
  switch (m->kind) {
    case EV_TITLE:
    case EV_PROGRESS:
    case EV_CURSOR:
    case EV_TEXT_INPUT: return (gpointer)((uintptr_t)m->view << 5 | m->kind);
    default: return NULL;
  }
}

static void emit(Message *m) {
  gpointer key = once(m);
  pthread_mutex_lock(&lock);
  if (m->kind == EV_CONSOLE && lines++ >= LINES) {
    lines--;
    pthread_mutex_unlock(&lock);
    message_free(m);
    return;
  }
  GList *before = key ? g_hash_table_lookup(newest, key) : NULL;
  if (before) {
    // In its place: at the end, one that always changes would never be told.
    message_free(before->data);
    before->data = m;
  } else {
    g_queue_push_tail(&events, m);
    // Nor before a load, say, that it came after.
    if (!key && m->kind != EV_CONSOLE) g_hash_table_remove_all(newest);
    if (key) g_hash_table_insert(newest, key, events.tail);
  }
  bool call = !woken;
  woken = true;
  pthread_mutex_unlock(&lock);
  if (call) wake();
}

static void emit_text(uint32_t kind, uint32_t view, const char *text) {
  Message *m = message_new(kind, view);
  field(m, text);
  emit(m);
}

// --- The platform WebKit draws and listens on -------------------------------

typedef struct { WPEView parent; Page *page; } YoreView;
typedef struct { WPEViewClass parent; } YoreViewClass;
typedef struct { WPEToplevel parent; } YoreToplevel;
typedef struct { WPEToplevelClass parent; } YoreToplevelClass;
typedef struct { WPEDisplay parent; WPEClipboard *clipboard; WPEDRMDevice *device; WPEBufferFormats *formats; } YoreDisplay;
typedef struct { WPEDisplayClass parent; } YoreDisplayClass;
typedef struct { WPEClipboard parent; } YoreClipboard;
typedef struct { WPEClipboardClass parent; } YoreClipboardClass;
typedef struct { WPEInputMethodContext parent; char *preedit; guint caret, from, to; bool composing; } YoreInput;
typedef struct { WPEInputMethodContextClass parent; } YoreInputClass;

G_DEFINE_TYPE(YoreView, yore_view, WPE_TYPE_VIEW)
G_DEFINE_TYPE(YoreToplevel, yore_toplevel, WPE_TYPE_TOPLEVEL)
G_DEFINE_TYPE(YoreDisplay, yore_display, WPE_TYPE_DISPLAY)
G_DEFINE_TYPE(YoreClipboard, yore_clipboard, WPE_TYPE_CLIPBOARD)
G_DEFINE_TYPE(YoreInput, yore_input, WPE_TYPE_INPUT_METHOD_CONTEXT)

static Page *page_of(WPEView *view) { return ((YoreView *)view)->page; }

static void unite(WPERectangle *into, const WPERectangle *add) {
  if (into->width <= 0) {
    *into = *add;
    return;
  }
  int right = MAX(into->x + into->width, add->x + add->width);
  int bottom = MAX(into->y + into->height, add->y + add->height);
  into->x = MIN(into->x, add->x);
  into->y = MIN(into->y, add->y);
  into->width = right - into->x;
  into->height = bottom - into->y;
}

static gboolean picture_shown(gpointer data) {
  Picture *picture = data;
  wpe_view_buffer_rendered(picture->view, picture->buffer);
  return G_SOURCE_REMOVE;
}

static gboolean picture_done(gpointer data) {
  Picture *picture = data;
  wpe_view_buffer_released(picture->view, picture->buffer);
  g_object_unref(picture->buffer);
  g_object_unref(picture->view);
  g_free(picture);
  return G_SOURCE_REMOVE;
}

static gboolean view_render(WPEView *view, WPEBuffer *buffer, const WPERectangle *damage, guint n,
                            GError **error) {
  Page *page = page_of(view);
  if (!page) {
    g_set_error_literal(error, WPE_VIEW_ERROR, WPE_VIEW_ERROR_RENDER_FAILED, "the page is closed");
    return FALSE;
  }
  WPERectangle whole = {0, 0, wpe_buffer_get_width(buffer), wpe_buffer_get_height(buffer)};
  Picture *next = g_new0(Picture, 1);
  next->view = g_object_ref(view);
  next->buffer = g_object_ref(buffer);
  if (!n) next->damage = whole;
  for (guint i = 0; i < n; i++) unite(&next->damage, &damage[i]);
  gpointer key = GUINT_TO_POINTER(page->id);
  pthread_mutex_lock(&lock);
  Picture *passed = g_hash_table_lookup(waiting, key);
  if (passed) unite(&next->damage, &passed->damage);
  g_hash_table_insert(waiting, key, next);
  pthread_mutex_unlock(&lock);
  // A newer picture came before the app looked: that one is never shown.
  if (passed) {
    picture_shown(passed);
    picture_done(passed);
  }
  emit(message_new(EV_FRAME, page->id));
  return TRUE;
}

static void view_cursor(WPEView *view, const char *name) {
  Page *page = page_of(view);
  if (page) emit_text(EV_CURSOR, page->id, name);
}

static void view_cursor_picture(WPEView *view, GBytes *bytes, guint width, guint height, guint stride,
                                guint x, guint y) {
  (void)bytes, (void)width, (void)height, (void)stride, (void)x, (void)y;
  view_cursor(view, "default");
}

static gboolean view_can_be_mapped(WPEView *view) {
  (void)view;
  return TRUE;
}

static void yore_view_init(YoreView *view) { (void)view; }
static void yore_view_class_init(YoreViewClass *class) {
  WPEViewClass *view = WPE_VIEW_CLASS(class);
  view->render_buffer = view_render;
  view->set_cursor_from_name = view_cursor;
  view->set_cursor_from_bytes = view_cursor_picture;
  view->can_be_mapped = view_can_be_mapped;
}

static gboolean resize_view(WPEToplevel *toplevel, WPEView *view, gpointer data) {
  (void)data;
  int width, height;
  wpe_toplevel_get_size(toplevel, &width, &height);
  wpe_view_resized(view, width, height);
  return FALSE;
}

static gboolean toplevel_resize(WPEToplevel *toplevel, int width, int height) {
  wpe_toplevel_resized(toplevel, width, height);
  wpe_toplevel_foreach_view(toplevel, resize_view, NULL);
  return TRUE;
}

static gboolean fullscreen_view(WPEToplevel *toplevel, WPEView *view, gpointer data) {
  (void)toplevel;
  Page *page = page_of(view);
  if (page) {
    Message *m = message_new(EV_FULLSCREEN, page->id);
    m->n[0] = GPOINTER_TO_INT(data);
    emit(m);
  }
  return FALSE;
}

/// The page fills its own view; the window around it stays as it is.
static gboolean toplevel_fullscreen(WPEToplevel *toplevel, gboolean on) {
  WPEToplevelState now = wpe_toplevel_get_state(toplevel);
  now = on ? now | WPE_TOPLEVEL_STATE_FULLSCREEN : now & ~WPE_TOPLEVEL_STATE_FULLSCREEN;
  wpe_toplevel_state_changed(toplevel, now);
  wpe_toplevel_foreach_view(toplevel, fullscreen_view, GINT_TO_POINTER(on));
  return TRUE;
}

static void yore_toplevel_init(YoreToplevel *toplevel) { (void)toplevel; }
static void yore_toplevel_class_init(YoreToplevelClass *class) {
  WPEToplevelClass *toplevel = WPE_TOPLEVEL_CLASS(class);
  toplevel->resize = toplevel_resize;
  toplevel->set_fullscreen = toplevel_fullscreen;
}

// The clipboard holds what the user last asked to paste, and nothing before:
// a page never reads the desktop's by itself.
static GBytes *clipboard_read(WPEClipboard *clipboard, const char *format) {
  (void)clipboard;
  if (!clipboard_text || !g_str_has_prefix(format, "text/plain")) return NULL;
  return g_bytes_new(clipboard_text, strlen(clipboard_text));
}

static void clipboard_changed(WPEClipboard *clipboard, GPtrArray *formats, gboolean is_local,
                              WPEClipboardContent *content) {
  WPE_CLIPBOARD_CLASS(yore_clipboard_parent_class)->changed(clipboard, formats, is_local, content);
  if (!is_local || !content) return;
  const char *text = wpe_clipboard_content_get_text(content);
  if (!text) return;
  g_free(clipboard_text);
  clipboard_text = g_strdup(text);
  emit_text(EV_COPIED, 0, text);
}

static void yore_clipboard_init(YoreClipboard *clipboard) { (void)clipboard; }
static void yore_clipboard_class_init(YoreClipboardClass *class) {
  WPEClipboardClass *clipboard = WPE_CLIPBOARD_CLASS(class);
  clipboard->read = clipboard_read;
  clipboard->changed = clipboard_changed;
}

static void input_tell(WPEInputMethodContext *input, bool active, int x, int y, int width, int height) {
  WPEView *view = wpe_input_method_context_get_view(input);
  Page *page = view ? page_of(view) : NULL;
  if (!page) return;
  Message *m = message_new(EV_TEXT_INPUT, page->id);
  m->n[0] = active;
  m->n[1] = wpe_input_method_context_get_input_purpose(input);
  m->n[2] = x, m->n[3] = y, m->n[4] = width, m->n[5] = height;
  emit(m);
}

static void input_preedit(WPEInputMethodContext *context, char **text, GList **underlines, guint *caret) {
  YoreInput *input = (YoreInput *)context;
  if (text) *text = g_strdup(input->preedit ? input->preedit : "");
  if (caret) *caret = input->caret;
  if (!underlines) return;
  guint length = input->preedit ? g_utf8_strlen(input->preedit, -1) : 0;
  *underlines = length ? g_list_prepend(NULL, wpe_input_method_underline_new(0, length)) : NULL;
}

static gboolean input_filter(WPEInputMethodContext *context, WPEEvent *event) {
  (void)context, (void)event;
  return FALSE;
}
static void input_focus_in(WPEInputMethodContext *context) { input_tell(context, true, 0, 0, 0, 0); }
static void input_focus_out(WPEInputMethodContext *context) { input_tell(context, false, 0, 0, 0, 0); }
static void input_area(WPEInputMethodContext *context, int x, int y, int width, int height) {
  input_tell(context, true, x, y, width, height);
}
static void input_surrounding(WPEInputMethodContext *context, const char *text, guint length, guint caret,
                              guint selection) {
  (void)context, (void)text, (void)length, (void)caret, (void)selection;
}
static void input_reset(WPEInputMethodContext *context) {
  YoreInput *input = (YoreInput *)context;
  g_clear_pointer(&input->preedit, g_free);
  input->composing = false;
}

static void yore_input_finalize(GObject *object) {
  g_free(((YoreInput *)object)->preedit);
  G_OBJECT_CLASS(yore_input_parent_class)->finalize(object);
}
static void yore_input_init(YoreInput *input) { (void)input; }
static void yore_input_class_init(YoreInputClass *class) {
  WPEInputMethodContextClass *input = WPE_INPUT_METHOD_CONTEXT_CLASS(class);
  input->get_preedit_string = input_preedit;
  input->filter_key_event = input_filter;
  input->focus_in = input_focus_in;
  input->focus_out = input_focus_out;
  input->set_cursor_area = input_area;
  input->set_surrounding = input_surrounding;
  input->reset = input_reset;
  G_OBJECT_CLASS(class)->finalize = yore_input_finalize;
}

static gboolean display_connect(WPEDisplay *display, GError **error) {
  (void)display, (void)error;
  return TRUE;
}
static WPEView *display_create_view(WPEDisplay *display) {
  return g_object_new(yore_view_get_type(), "display", display, NULL);
}
static WPEToplevel *display_create_toplevel(WPEDisplay *display, guint max_views) {
  return g_object_new(yore_toplevel_get_type(), "display", display, "max-views", max_views, NULL);
}
static WPEClipboard *display_clipboard(WPEDisplay *display) { return ((YoreDisplay *)display)->clipboard; }
static WPEInputMethodContext *display_create_input(WPEDisplay *display, WPEView *view) {
  (void)display;
  WPEInputMethodContext *input = g_object_new(yore_input_get_type(), "view", view, NULL);
  g_object_set_data(G_OBJECT(view), "yore-input", input);
  return input;
}
static WPEDRMDevice *display_device(WPEDisplay *display) { return ((YoreDisplay *)display)->device; }
static WPEBufferFormats *display_formats(WPEDisplay *display) { return ((YoreDisplay *)display)->formats; }
static gboolean display_explicit_sync(WPEDisplay *display) {
  (void)display;
  return FALSE;
}

static void yore_display_init(YoreDisplay *display) { (void)display; }
static void yore_display_class_init(YoreDisplayClass *class) {
  WPEDisplayClass *display = WPE_DISPLAY_CLASS(class);
  display->connect = display_connect;
  display->create_view = display_create_view;
  display->create_toplevel = display_create_toplevel;
  display->get_clipboard = display_clipboard;
  display->create_input_method_context = display_create_input;
  display->get_drm_device = display_device;
  display->get_preferred_buffer_formats = display_formats;
  display->use_explicit_sync = display_explicit_sync;
}

// --- Questions a page asks --------------------------------------------------

static void question_free(gpointer data) {
  Question *q = data;
  if (q->dialog) webkit_script_dialog_unref(q->dialog);
  g_clear_object(&q->object);
  g_free(q);
}

static Message *ask(Page *page, enum Ask kind, gpointer object, WebKitScriptDialog *dialog) {
  Question *q = g_new0(Question, 1);
  q->kind = kind;
  q->view = page->id;
  q->object = object ? g_object_ref(object) : NULL;
  q->dialog = dialog ? webkit_script_dialog_ref(dialog) : NULL;
  uint32_t number = next_number++;
  g_hash_table_insert(questions, GUINT_TO_POINTER(number), q);
  Message *m = message_new(EV_ASK, page->id);
  m->n[0] = number;
  m->n[1] = kind;
  return m;
}

/// The question about `object` needs no answer any more.
static void ask_over(gpointer object) {
  GHashTableIter each;
  gpointer key, value;
  g_hash_table_iter_init(&each, questions);
  while (g_hash_table_iter_next(&each, &key, &value)) {
    Question *q = value;
    if (q->object != object) continue;
    Message *m = message_new(EV_ASK_OVER, q->view);
    m->n[0] = GPOINTER_TO_UINT(key);
    g_hash_table_iter_remove(&each);
    emit(m);
    return;
  }
}

static gboolean on_dialog(WebKitWebView *web, WebKitScriptDialog *dialog, Page *page) {
  (void)web;
  enum Ask kind = ASK_ALERT;
  switch (webkit_script_dialog_get_dialog_type(dialog)) {
    case WEBKIT_SCRIPT_DIALOG_ALERT: kind = ASK_ALERT; break;
    case WEBKIT_SCRIPT_DIALOG_CONFIRM: kind = ASK_CONFIRM; break;
    case WEBKIT_SCRIPT_DIALOG_PROMPT: kind = ASK_PROMPT; break;
    case WEBKIT_SCRIPT_DIALOG_BEFORE_UNLOAD_CONFIRM: kind = ASK_LEAVE; break;
  }
  Message *m = ask(page, kind, NULL, dialog);
  field(m, webkit_script_dialog_get_message(dialog));
  if (kind == ASK_PROMPT) field(m, webkit_script_dialog_prompt_get_default_text(dialog));
  emit(m);
  return TRUE;
}

static gboolean on_authenticate(WebKitWebView *web, WebKitAuthenticationRequest *request, Page *page) {
  (void)web;
  switch (webkit_authentication_request_get_scheme(request)) {
    case WEBKIT_AUTHENTICATION_SCHEME_SERVER_TRUST_EVALUATION_REQUESTED:
    case WEBKIT_AUTHENTICATION_SCHEME_CLIENT_CERTIFICATE_REQUESTED:
    case WEBKIT_AUTHENTICATION_SCHEME_CLIENT_CERTIFICATE_PIN_REQUESTED:
      return FALSE;
    default: break;
  }
  Message *m = ask(page, ASK_PASSWORD, request, NULL);
  m->n[2] = webkit_authentication_request_is_retry(request);
  field(m, webkit_authentication_request_get_host(request));
  field(m, webkit_authentication_request_get_realm(request));
  emit(m);
  return TRUE;
}

static gboolean on_files(WebKitWebView *web, WebKitFileChooserRequest *request, Page *page) {
  (void)web;
  const char *const *types = webkit_file_chooser_request_get_mime_types(request);
  char *joined = types ? g_strjoinv("\n", (char **)types) : NULL;
  Message *m = ask(page, ASK_FILES, request, NULL);
  m->n[2] = webkit_file_chooser_request_get_select_multiple(request);
  field(m, joined);
  g_free(joined);
  emit(m);
  return TRUE;
}

static gboolean on_permission(WebKitWebView *web, WebKitPermissionRequest *request, Page *page) {
  (void)web;
  const char *what = NULL;
  if (WEBKIT_IS_GEOLOCATION_PERMISSION_REQUEST(request)) what = "location";
  else if (WEBKIT_IS_NOTIFICATION_PERMISSION_REQUEST(request)) what = "notifications";
  else if (WEBKIT_IS_USER_MEDIA_PERMISSION_REQUEST(request)) {
    WebKitUserMediaPermissionRequest *media = WEBKIT_USER_MEDIA_PERMISSION_REQUEST(request);
    bool video = webkit_user_media_permission_is_for_video_device(media);
    bool audio = webkit_user_media_permission_is_for_audio_device(media);
    if (video || audio) what = video && audio ? "camera and microphone" : video ? "camera" : "microphone";
  }
  if (!what) {
    webkit_permission_request_deny(request);
    return TRUE;
  }
  Message *m = ask(page, ASK_PERMISSION, request, NULL);
  field(m, what);
  emit(m);
  return TRUE;
}

static void on_menu_closed(WebKitOptionMenu *menu, gpointer data) {
  (void)data;
  ask_over(menu);
}

static gboolean on_menu(WebKitWebView *web, WebKitOptionMenu *menu, WebKitRectangle *at, Page *page) {
  (void)web;
  Message *m = ask(page, ASK_MENU, menu, NULL);
  m->n[2] = at->x, m->n[3] = at->y, m->n[4] = at->width, m->n[5] = at->height;
  guint count = webkit_option_menu_get_n_items(menu);
  for (guint i = 0; i < count; i++) {
    WebKitOptionMenuItem *item = webkit_option_menu_get_item(menu, i);
    char *line = g_strdup_printf("%s%s%s%s\t%s", webkit_option_menu_item_is_group_label(item) ? "g" : "",
                                 webkit_option_menu_item_is_group_child(item) ? "c" : "",
                                 webkit_option_menu_item_is_enabled(item) ? "" : "d",
                                 webkit_option_menu_item_is_selected(item) ? "s" : "",
                                 webkit_option_menu_item_get_label(item));
    field(m, line);
    g_free(line);
  }
  g_signal_connect(menu, "close", G_CALLBACK(on_menu_closed), NULL);
  emit(m);
  return TRUE;
}

/// A download to `path` has begun, or has ended.
static void set_unfinished(const char *path, bool begun) {
  if (!path) return;
  pthread_mutex_lock(&lock);
  if (begun) g_hash_table_add(unfinished, g_strdup(path));
  else g_hash_table_remove(unfinished, path);
  pthread_mutex_unlock(&lock);
}

static void answer(const Message *m, const char **fields) {
  gpointer key = GUINT_TO_POINTER((uint32_t)m->n[0]);
  Question *q = g_hash_table_lookup(questions, key);
  if (!q) return;
  g_hash_table_steal(questions, key);
  int yes = (int)m->n[1];
  switch (q->kind) {
    case ASK_CONFIRM:
    case ASK_LEAVE: webkit_script_dialog_confirm_set_confirmed(q->dialog, yes > 0); break;
    case ASK_PROMPT:
      if (yes > 0) webkit_script_dialog_prompt_set_text(q->dialog, fields[0]);
      break;
    case ASK_ALERT: break;
    case ASK_PASSWORD: {
      WebKitAuthenticationRequest *request = WEBKIT_AUTHENTICATION_REQUEST(q->object);
      if (yes <= 0) {
        webkit_authentication_request_cancel(request);
        break;
      }
      WebKitCredential *credential =
          webkit_credential_new(fields[0], fields[1], WEBKIT_CREDENTIAL_PERSISTENCE_FOR_SESSION);
      webkit_authentication_request_authenticate(request, credential);
      webkit_credential_free(credential);
      break;
    }
    case ASK_FILES: {
      WebKitFileChooserRequest *request = WEBKIT_FILE_CHOOSER_REQUEST(q->object);
      if (yes > 0) webkit_file_chooser_request_select_files(request, fields);
      else webkit_file_chooser_request_cancel(request);
      break;
    }
    case ASK_PERMISSION:
      if (yes > 0) webkit_permission_request_allow(WEBKIT_PERMISSION_REQUEST(q->object));
      else webkit_permission_request_deny(WEBKIT_PERMISSION_REQUEST(q->object));
      break;
    case ASK_MENU: {
      WebKitOptionMenu *menu = WEBKIT_OPTION_MENU(q->object);
      g_signal_handlers_disconnect_by_func(menu, on_menu_closed, NULL);
      if (yes >= 0) webkit_option_menu_activate_item(menu, yes);
      webkit_option_menu_close(menu);
      break;
    }
    case ASK_SAVE: {
      WebKitDownload *download = WEBKIT_DOWNLOAD(q->object);
      // Only the file the user said to replace is, once there is all of the
      // new one: until then that is beside it. One that came to be there since
      // stays. The name is taken here, as WebKit, told not to replace what is
      // there, removes it.
      bool replace = yes > 0 && fields[1] && *fields[1];
      char *path = NULL;
      int made = -1;
      for (int i = 1; yes > 0 && made < 0 && i < 100; i++) {
        g_free(path);
        path = !replace  ? g_strdup(fields[0])
               : i == 1 ? g_strdup_printf("%s.part", fields[0])
                        : g_strdup_printf("%s.part%d", fields[0], i);
        made = open(path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0666);
        if (!replace || errno != EEXIST) break;
      }
      if (made >= 0) {
        close(made);
        if (replace) g_object_set_data_full(G_OBJECT(download), "yore-replaces", g_strdup(fields[0]), g_free);
        set_unfinished(path, true);
        webkit_download_set_allow_overwrite(download, TRUE);
        webkit_download_set_destination(download, path);
        g_free(path);
        break;
      }
      if (yes > 0) {
        const char *why = g_strerror(errno);
        g_free(path);
        Message *no = message_new(EV_DOWNLOADED, q->view);
        field(no, fields[0]);
        field(no, why);
        emit(no);
      }
      webkit_download_cancel(download);
      break;
    }
  }
  if (q->dialog) webkit_script_dialog_close(q->dialog);
  question_free(q);
}

// --- Where a page may go ----------------------------------------------------

/// Whether two addresses are of one kind.
static bool alike(const char *one, const char *other) {
  char *a = one ? g_uri_parse_scheme(one) : NULL, *b = other ? g_uri_parse_scheme(other) : NULL;
  bool same = a && b && !strcmp(a, b);
  g_free(a), g_free(b);
  return same;
}

/// Whether the app answers an address itself.
static bool own(const char *address) {
  char *scheme = address ? g_uri_parse_scheme(address) : NULL;
  bool found = scheme && g_strv_contains((const char *const *)own_schemes, scheme);
  g_free(scheme);
  return found;
}

/// Whether an address is of this computer's files.
static bool of_files(const char *address) {
  char *scheme = address ? g_uri_parse_scheme(address) : NULL;
  bool found = scheme && webkit_security_manager_uri_scheme_is_local(
                             webkit_web_context_get_security_manager(context), scheme);
  g_free(scheme);
  return found;
}

/// Whether the app or the user sent the page to `address`.
static bool sent_to(Page *page, const char *address) {
  size_t length = address ? strcspn(address, "#") : 0;
  return length && page->going && strcspn(page->going, "#") == length && !strncmp(address, page->going, length);
}

/// Whose the page that is there is. Its process says so, which a page that has
/// taken it over could say wrong: one of the app's own is that only when it
/// came to be so on a way known here, and then it is an address, not an origin.
static const char *whose(const Page *page) {
  if (!own(page->origin)) return page->origin;
  return alike(page->origin, page->place) ? page->place : NULL;
}

/// An address less the part of the page it names.
static char *whole(const char *address) { return g_strndup(address, strcspn(address, "#")); }

/// The place whose rights the page had at `address`; NULL if it never was
/// there. To be freed.
static char *place_at(Page *page, const char *address) {
  char *key = address ? whole(address) : NULL;
  char *place = key ? g_strdup(g_hash_table_lookup(page->been, key)) : NULL;
  g_free(key);
  return place;
}

/// The page is, or is about to be, at one of the app's own addresses. At a file
/// that the page before led to it has the rights of that one, not more.
static void remember(Page *page, const char *address, const char *place) {
  g_hash_table_replace(page->been, whole(address), whole(place));
}

/// The page is at `address` now. Of the app's own it is at one the app or the
/// user sent it to, or that one of the same kind led to.
static void arrive(Page *page, const char *address) {
  // Empty, it is still whose it was.
  if (!address || !*address || g_str_has_prefix(address, "about:")) return;
  char *place = NULL;
  // (What stands in for a page that did not come is at none.)
  if (own(address) && g_strcmp0(address, page->missing)) {
    if (page->sent) place = place_at(page, address);
    else if (alike(address, page->place)) place = g_strdup(of_files(address) ? page->place : address);
  }
  if (place) remember(page, address, place);
  g_clear_pointer(&page->missing, g_free);
  g_free(page->place);
  page->place = place;
}

static void send_to(Page *page, const char *address) {
  g_free(page->going);
  page->going = g_strdup(address);
}

/// The app or the user names an address of the app's own.
static void open_at(Page *page, const char *address) {
  if (own(address)) remember(page, address, address);
  send_to(page, address);
}

/// The page goes where it was. That it was there is known here for the app's
/// own addresses, which WebKit takes from the page's process.
static void go_again(Page *page, const char *address) {
  char *place = place_at(page, address);
  if (place || !own(address)) send_to(page, address);
  else g_clear_pointer(&page->going, g_free);
  g_free(place);
  g_clear_pointer(&page->missing, g_free);
}

static void go(Page *page, const char *address) {
  g_clear_pointer(&page->missing, g_free);
  webkit_web_view_load_uri(page->web, address);
  open_at(page, webkit_web_view_get_uri(page->web));
}

/// Back or forward, to a page that was there.
static void walk(Page *page, WebKitBackForwardListItem *item) {
  if (!item) return;
  go_again(page, webkit_back_forward_list_item_get_uri(item));
  webkit_web_view_go_to_back_forward_list_item(page->web, item);
}

// --- What a page reports ----------------------------------------------------

static void on_title(WebKitWebView *web, GParamSpec *spec, Page *page) {
  (void)spec;
  emit_text(EV_TITLE, page->id, webkit_web_view_get_title(web));
}

static gboolean tell_location(gpointer data) {
  Page *page = data;
  if (page->location) g_source_remove(page->location);
  page->location = 0;
  if (page->leaving) return G_SOURCE_REMOVE;
  // A page's script may give it another address. (One the app sent it to is
  // told before the page leaves for it.)
  const char *address = webkit_web_view_get_uri(page->web);
  if (own(address) && alike(address, page->place) && !sent_to(page, address))
    remember(page, address, of_files(address) ? page->place : address);
  GList *behind = webkit_back_forward_list_get_back_list(webkit_web_view_get_back_forward_list(page->web));
  Message *m = message_new(EV_LOCATION, page->id);
  m->n[0] = webkit_web_view_can_go_back(page->web);
  m->n[1] = webkit_web_view_can_go_forward(page->web);
  m->n[2] = g_list_length(behind);
  m->n[3] = of_files(page->place);
  g_list_free(behind);
  field(m, address);
  emit(m);
  return G_SOURCE_REMOVE;
}

/// The address is also that of a page only asked for: whether it is one is
/// known once WebKit has said that a load started.
static void on_location(WebKitWebView *web, GParamSpec *spec, Page *page) {
  (void)web, (void)spec;
  if (!page->location) page->location = g_idle_add_full(G_PRIORITY_DEFAULT, tell_location, page, NULL);
}

static void on_progress(WebKitWebView *web, GParamSpec *spec, Page *page) {
  (void)spec;
  Message *m = message_new(EV_PROGRESS, page->id);
  m->n[0] = webkit_web_view_get_estimated_load_progress(web);
  emit(m);
}

static void on_load(WebKitWebView *web, WebKitLoadEvent event, Page *page) {
  Message *m = message_new(EV_LOAD, page->id);
  m->n[0] = event;
  field(m, webkit_web_view_get_uri(web));
  page->leaving = event == WEBKIT_LOAD_STARTED || event == WEBKIT_LOAD_REDIRECTED;
  if (event == WEBKIT_LOAD_STARTED) page->sent = sent_to(page, webkit_web_view_get_uri(web));
  if (event == WEBKIT_LOAD_COMMITTED) {
    arrive(page, webkit_web_view_get_uri(web));
    g_clear_pointer(&page->origin, g_free);
    g_clear_pointer(&page->going, g_free);
    page->sent = false;
    page->press = 0;  // it was the page before that was pressed
    tell_location(page);
  }
  emit(m);
}

static void failed(Page *page, const char *address, const char *why, enum Failed how) {
  Message *m = message_new(EV_FAILED, page->id);
  m->n[0] = how;
  field(m, address);
  field(m, why);
  emit(m);
}

static gboolean on_failed(WebKitWebView *web, WebKitLoadEvent event, const char *address, GError *error,
                          Page *page) {
  (void)event;
  page->leaving = false;
  // Unless a newer load, maybe of the same address, is why.
  bool newer = g_error_matches(error, WEBKIT_NETWORK_ERROR, WEBKIT_NETWORK_ERROR_CANCELLED) &&
               sent_to(page, webkit_web_view_get_uri(web));
  if (!newer && sent_to(page, address)) g_clear_pointer(&page->going, g_free);
  // Another page was asked for, or this one became a download.
  if (g_error_matches(error, WEBKIT_NETWORK_ERROR, WEBKIT_NETWORK_ERROR_CANCELLED) ||
      g_error_matches(error, WEBKIT_POLICY_ERROR,
                      WEBKIT_POLICY_ERROR_FRAME_LOAD_INTERRUPTED_BY_POLICY_CHANGE))
    return TRUE;
  failed(page, address, error->message, FAILED_LOAD);
  return TRUE;
}

static gboolean on_doubtful(WebKitWebView *web, const char *address, GTlsCertificate *certificate,
                            GTlsCertificateFlags errors, Page *page) {
  (void)web, (void)certificate;
  const char *why = "its certificate cannot be trusted";
  if (errors & G_TLS_CERTIFICATE_BAD_IDENTITY) why = "its certificate is for another site";
  else if (errors & G_TLS_CERTIFICATE_EXPIRED) why = "its certificate has expired";
  else if (errors & G_TLS_CERTIFICATE_NOT_ACTIVATED) why = "its certificate is not valid yet";
  else if (errors & G_TLS_CERTIFICATE_UNKNOWN_CA) why = "nobody this computer trusts signed its certificate";
  else if (errors & G_TLS_CERTIFICATE_REVOKED) why = "its certificate was revoked";
  failed(page, address, why, FAILED_IDENTITY);
  return TRUE;
}

static Page *page_new(uint32_t id, WebKitWebView *web, int flags, int width, int height, double scale);

static void tell_new_window(Page *page, WebKitNavigationAction *action, uint32_t opened) {
  Message *m = message_new(EV_NEW_WINDOW, page->id);
  m->n[0] = opened;
  field(m, webkit_uri_request_get_uri(webkit_navigation_action_get_request(action)));
  emit(m);
}

/// Whether an address is a page's, and not another program's (mailto:).
static bool shows(const char *address) {
  static const char *const pages[] = {"http", "https", "about", "data", "blob", "javascript", NULL};
  char *scheme = address ? g_uri_parse_scheme(address) : NULL;
  bool found = !scheme || g_strv_contains(pages, scheme) || own(address);
  g_free(scheme);
  return found;
}

/// Whether an address is another program's. A press on it is told of, and no
/// page goes there, a new one included.
static bool outside(Page *page, WebKitNavigationAction *action, const char *address) {
  if (shows(address)) return false;
  if (webkit_navigation_action_is_user_gesture(action)) emit_text(EV_OUTSIDE, page->id, address);
  return true;
}

/// The new page belongs to the one that opened it (window.opener), so WebKit
/// makes it here and the app takes it over by its number.
static WebKitWebView *on_create(WebKitWebView *web, WebKitNavigationAction *action, Page *page) {
  if (page->flags & FLAG_CONTENT) {
    tell_new_window(page, action, 0);
    return NULL;
  }
  const char *address = webkit_uri_request_get_uri(webkit_navigation_action_get_request(action));
  if (outside(page, action, address) || (own(address) && !alike(address, whose(page)))) return NULL;
  int width, height;
  wpe_toplevel_get_size(page->toplevel, &width, &height);
  WebKitWebView *opened =
      g_object_new(WEBKIT_TYPE_WEB_VIEW, "related-view", web, "settings", settings, NULL);
  uint32_t id = next_opened++;
  Page *next = page_new(id, opened, page->flags, width, height, wpe_toplevel_get_scale(page->toplevel));
  // Empty, it is its opener's.
  next->origin = g_strdup(page->origin);
  next->place = g_strdup(page->place);
  if (page->apart && !g_strcmp0(address, page->apart)) open_at(next, address);
  g_clear_pointer(&page->apart, g_free);
  tell_new_window(page, action, id);
  return opened;
}

static void on_close(WebKitWebView *web, Page *page) {
  (void)web;
  emit(message_new(EV_CLOSED, page->id));
}

/// How long after a click or an Enter a page may say that a link was pressed.
#define PRESS_US (2 * G_USEC_PER_SEC)

/// Whether the user pressed something in the page just now. Its process says
/// what; that there was a press, and only one, is known here.
static bool was_pressed(Page *page) {
  bool yes = page->press && g_get_monotonic_time() - page->press < PRESS_US;
  page->press = 0;
  return yes;
}

/// What process.c tells.
static gboolean on_user_message(WebKitWebView *web, WebKitUserMessage *message, Page *page) {
  (void)web;
  const char *what = webkit_user_message_get_name(message);
  GVariant *values = webkit_user_message_get_parameters(message);
  if (!values || !g_variant_is_of_type(values, G_VARIANT_TYPE("(bs)"))) return FALSE;
  gboolean yes;
  const char *text;
  g_variant_get(values, "(b&s)", &yes, &text);
  if (!strcmp(what, "console")) {
    Message *m = message_new(EV_CONSOLE, page->id);
    m->n[0] = yes;
    size_t length = strnlen(text, LINE_BYTES);
    while (length && ((unsigned char)text[length] & 0xC0) == 0x80) length--;
    char *line = g_strndup(text, length);
    field(m, line);
    g_free(line);
    emit(m);
  } else if (!strcmp(what, "document")) {
    g_free(page->origin);
    page->origin = g_strdup(text);
  } else if (!strcmp(what, "pressed") && !(page->flags & FLAG_CONTENT) && own(text) && was_pressed(page)) {
    // In a page of the same kind the link does the rest itself. No other leads
    // to a file. `yes`: in a new page.
    if (alike(text, whose(page))) {
      if (!yes) open_at(page, text);
      g_free(page->apart);
      page->apart = yes ? g_strdup(text) : NULL;
    }
    else if (of_files(text)) return TRUE;
    else if (yes) emit_text(EV_NEW_WINDOW, page->id, text);
    else go(page, text);
  }
  return TRUE;
}

static void on_bridge(WebKitUserContentManager *content, JSCValue *value, Page *page) {
  (void)content;
  char *text = jsc_value_to_string(value);
  emit_text(EV_MESSAGE, page->id, text);
  g_free(text);
}

static gboolean on_policy(WebKitWebView *web, WebKitPolicyDecision *decision, WebKitPolicyDecisionType type,
                          Page *page) {
  if (type == WEBKIT_POLICY_DECISION_TYPE_NAVIGATION_ACTION) {
    // A middle click, or a click with Control, opens a page of its own.
    WebKitNavigationAction *action = webkit_navigation_policy_decision_get_navigation_action(
        WEBKIT_NAVIGATION_POLICY_DECISION(decision));
    const char *address = webkit_uri_request_get_uri(webkit_navigation_action_get_request(action));
    if (outside(page, action, address)) {
      webkit_policy_decision_ignore(decision);
      return TRUE;
    }
    WebKitNavigationType how = webkit_navigation_action_get_navigation_type(action);
    // Only the user leaves for one of the app's own pages from another kind of
    // page, never the page by itself (process.c's "pressed"). Nor does a frame
    // in it, and which frame this is about WebKit does not say. (None of the
    // app's own redirects: a redirect is always the web's.)
    bool redirect = webkit_navigation_action_is_redirect(action);
    if (own(address) && !sent_to(page, address) && (redirect || !alike(address, whose(page)))) {
      webkit_policy_decision_ignore(decision);
      // One of a frame's, in a page that is there, is no matter of the user's.
      if (redirect && page->leaving) failed(page, address, "", FAILED_SENT);
      return TRUE;
    }
    if (page->flags & FLAG_CONTENT) {
      // It stays on what the app gave it, whatever is in that. What goes by
      // itself may be a frame, which WebKit does not say: that is let go, and
      // refused below once it is the page's own answer that comes. Nothing is
      // answered for an empty page.
      const char *here = webkit_web_view_get_uri(web);
      const char *part = strchr(address, '#');
      bool within = part && here && strcspn(here, "#") == (size_t)(part - address) &&
                    !strncmp(here, address, part - address);
      if (within || sent_to(page, address) ||
          (how == WEBKIT_NAVIGATION_TYPE_OTHER && !g_str_has_prefix(address, "about:blank")))
        return FALSE;
      webkit_policy_decision_ignore(decision);
      return TRUE;
    }
    if (how != WEBKIT_NAVIGATION_TYPE_LINK_CLICKED ||
        (webkit_navigation_action_get_mouse_button(action) != 2 &&
         !(webkit_navigation_action_get_modifiers(action) & WPE_MODIFIER_KEYBOARD_CONTROL)))
      return FALSE;
    tell_new_window(page, action, 0);
    webkit_policy_decision_ignore(decision);
    return TRUE;
  }
  if (type == WEBKIT_POLICY_DECISION_TYPE_RESPONSE) {
    WebKitResponsePolicyDecision *response = WEBKIT_RESPONSE_POLICY_DECISION(decision);
    const char *address = webkit_uri_request_get_uri(webkit_response_policy_decision_get_request(response));
    // Content that goes elsewhere by itself; or a frame that asked for the very
    // address the user is on the way to.
    bool whole = webkit_response_policy_decision_is_main_frame_main_resource(response);
    if (whole ? page->flags & FLAG_CONTENT && !page->sent : own(address) && !alike(address, whose(page))) {
      webkit_policy_decision_ignore(decision);
      return TRUE;
    }
  }
  if (type == WEBKIT_POLICY_DECISION_TYPE_RESPONSE &&
      !webkit_response_policy_decision_is_mime_type_supported(WEBKIT_RESPONSE_POLICY_DECISION(decision))) {
    webkit_policy_decision_download(decision);
    return TRUE;
  }
  return FALSE;
}

typedef struct { uint32_t view; double number; Message *menu; } Evaluation;

static void on_selection(GObject *object, GAsyncResult *result, gpointer data) {
  Message *m = data;
  JSCValue *value = webkit_web_view_evaluate_javascript_finish(WEBKIT_WEB_VIEW(object), result, NULL);
  char *text = value ? jsc_value_to_string(value) : NULL;
  field(m, text);
  g_free(text);
  g_clear_object(&value);
  emit(m);
}

static gboolean on_context_menu(WebKitWebView *web, WebKitContextMenu *menu, WebKitHitTestResult *hit,
                                Page *page) {
  int x = 0, y = 0;
  webkit_context_menu_get_position(menu, &x, &y);
  Message *m = message_new(EV_CONTEXT_MENU, page->id);
  m->n[0] = x, m->n[1] = y;
  m->n[2] = webkit_hit_test_result_context_is_editable(hit);
  field(m, webkit_hit_test_result_context_is_link(hit) ? webkit_hit_test_result_get_link_uri(hit) : NULL);
  field(m, webkit_hit_test_result_get_link_label(hit));
  field(m, webkit_hit_test_result_context_is_image(hit) ? webkit_hit_test_result_get_image_uri(hit) : NULL);
  field(m, webkit_hit_test_result_context_is_media(hit) ? webkit_hit_test_result_get_media_uri(hit) : NULL);
  static const char chosen[] =
      "(()=>{const e=document.activeElement;"
      "if(e&&typeof e.selectionStart==='number'&&e.type!=='password')"
      "return e.value.slice(e.selectionStart,e.selectionEnd);"
      "return String(getSelection())})()";
  webkit_web_view_evaluate_javascript(web, chosen, -1, bridge_world, NULL, NULL, on_selection, m);
  return TRUE;
}

static void on_gone(WebKitWebView *web, WebKitWebProcessTerminationReason reason, Page *page) {
  (void)web;
  g_clear_pointer(&page->going, g_free);
  Message *m = message_new(EV_GONE, page->id);
  m->n[0] = reason;
  emit(m);
}

// --- Downloads --------------------------------------------------------------

static gboolean on_destination(WebKitDownload *download, const char *name, gpointer data) {
  (void)data;
  WebKitWebView *web = webkit_download_get_web_view(download);
  Page *page = web ? g_object_get_data(G_OBJECT(web), "yore-page") : NULL;
  if (!page) {
    webkit_download_cancel(download);
    return TRUE;
  }
  Message *m = ask(page, ASK_SAVE, download, NULL);
  WebKitURIResponse *response = webkit_download_get_response(download);
  field(m, name);
  field(m, webkit_uri_request_get_uri(webkit_download_get_request(download)));
  field(m, response ? webkit_uri_response_get_mime_type(response) : NULL);
  emit(m);
  return TRUE;
}

static void downloaded(WebKitDownload *download, const char *why) {
  WebKitWebView *web = webkit_download_get_web_view(download);
  Page *page = web ? g_object_get_data(G_OBJECT(web), "yore-page") : NULL;
  const char *made = webkit_download_get_destination(download);
  const char *replaces = g_object_get_data(G_OBJECT(download), "yore-replaces");
  Message *m = message_new(EV_DOWNLOADED, page ? page->id : 0);
  field(m, replaces ? replaces : made);
  field(m, why);
  field(m, replaces && !why ? made : NULL);
  emit(m);
}

static void on_download_failed(WebKitDownload *download, GError *error, gpointer data) {
  (void)data;
  g_object_set_data(G_OBJECT(download), "yore-failed", download);
  const char *made = webkit_download_get_destination(download);
  if (g_object_get_data(G_OBJECT(download), "yore-replaces")) unlink(made);
  set_unfinished(made, false);
  if (!g_error_matches(error, WEBKIT_DOWNLOAD_ERROR, WEBKIT_DOWNLOAD_ERROR_CANCELLED_BY_USER))
    downloaded(download, error->message);
}

static void on_download_finished(WebKitDownload *download, gpointer data) {
  (void)data;
  set_unfinished(webkit_download_get_destination(download), false);
  if (!g_object_get_data(G_OBJECT(download), "yore-failed")) downloaded(download, NULL);
}

static void on_download(WebKitNetworkSession *session, WebKitDownload *download, gpointer data) {
  (void)session, (void)data;
  g_signal_connect(download, "decide-destination", G_CALLBACK(on_destination), NULL);
  g_signal_connect(download, "failed", G_CALLBACK(on_download_failed), NULL);
  g_signal_connect(download, "finished", G_CALLBACK(on_download_finished), NULL);
}

// --- Addresses the app answers itself ---------------------------------------

static void add_header(const char *name, const char *value, gpointer data) {
  g_string_append_printf(data, "%s: %s\n", name, value);
}

/// The most a page sends to an address of the app's.
#define BODY_BYTES (8 << 20)

static void refuse(WebKitURISchemeRequest *request, guint status) {
  GInputStream *nothing = g_memory_input_stream_new();
  WebKitURISchemeResponse *response = webkit_uri_scheme_response_new(nothing, 0);
  webkit_uri_scheme_response_set_status(response, status, NULL);
  webkit_uri_scheme_request_finish_with_response(request, response);
  g_object_unref(response);
  g_object_unref(nothing);
}

static void on_request(WebKitURISchemeRequest *request, gpointer data) {
  (void)data;
  WebKitWebView *web = webkit_uri_scheme_request_get_web_view(request);
  Page *page = web ? g_object_get_data(G_OBJECT(web), "yore-page") : NULL;
  Message *m = message_new(EV_REQUEST, page ? page->id : 0);
  field(m, webkit_uri_scheme_request_get_uri(request));
  field(m, webkit_uri_scheme_request_get_http_method(request));
  GString *headers = g_string_new(NULL);
  SoupMessageHeaders *list = webkit_uri_scheme_request_get_http_headers(request);
  if (list) soup_message_headers_foreach(list, add_header, headers);
  field(m, headers->str);
  g_string_free(headers, TRUE);
  // Once: what else the page there asks for is not the next page. A file it was
  // led to is asked for again as it was then: for the place it had.
  const char *address = webkit_uri_scheme_request_get_uri(request);
  bool next = page && sent_to(page, address);
  char *place = next ? place_at(page, address) : NULL;
  if (next) g_clear_pointer(&page->going, g_free);
  size_t length = strcspn(address, "#");
  bool led = place && (strlen(place) != length || strncmp(place, address, length));
  field(m, led ? place : page ? whose(page) : NULL);
  g_free(place);
  m->n[2] = next && !led;
  m->n[1] = m->text->len;
  GInputStream *body = webkit_uri_scheme_request_get_http_body(request);
  guint8 part[16384];
  gssize got;
  while (body && m->text->len - m->n[1] <= BODY_BYTES &&
         (got = g_input_stream_read(body, part, sizeof part, NULL, NULL)) > 0)
    g_byte_array_append(m->text, part, (guint)got);
  g_clear_object(&body);
  if (m->text->len - m->n[1] > BODY_BYTES) {
    message_free(m);
    refuse(request, 413);
    return;
  }
  uint32_t number = next_number++;
  g_hash_table_insert(requests, GUINT_TO_POINTER(number), g_object_ref(request));
  m->n[0] = number;
  emit(m);
}

static void respond(const Message *m) {
  gpointer key = GUINT_TO_POINTER((uint32_t)m->n[0]);
  WebKitURISchemeRequest *request = g_hash_table_lookup(requests, key);
  if (!request) return;
  g_hash_table_steal(requests, key);
  const char *type = (const char *)m->text->data;
  const char *headers = type + strlen(type) + 1;
  size_t from = (size_t)m->n[2];
  GBytes *body = g_bytes_new(m->text->data + from, m->text->len - from);
  GInputStream *stream = g_memory_input_stream_new_from_bytes(body);
  WebKitURISchemeResponse *response = webkit_uri_scheme_response_new(stream, g_bytes_get_size(body));
  webkit_uri_scheme_response_set_status(response, (guint)m->n[1], NULL);
  if (*type) webkit_uri_scheme_response_set_content_type(response, type);
  if (*headers) {
    SoupMessageHeaders *list = soup_message_headers_new(SOUP_MESSAGE_HEADERS_RESPONSE);
    char **lines = g_strsplit(headers, "\n", -1);
    for (char **line = lines; *line; line++) {
      char *colon = strchr(*line, ':');
      if (!colon) continue;
      *colon = 0;
      soup_message_headers_append(list, *line, g_strstrip(colon + 1));
    }
    g_strfreev(lines);
    webkit_uri_scheme_response_set_http_headers(response, list);
  }
  webkit_uri_scheme_request_finish_with_response(request, response);
  g_object_unref(response);
  g_object_unref(stream);
  g_bytes_unref(body);
  g_object_unref(request);
}

// --- What the app asks for --------------------------------------------------

/// Whoever closes a page says no to all it asked.
static void answer_none(uint32_t view) {
  GArray *open = g_array_new(FALSE, FALSE, sizeof(uint32_t));
  GHashTableIter each;
  gpointer key, value;
  g_hash_table_iter_init(&each, questions);
  while (g_hash_table_iter_next(&each, &key, &value))
    if (((Question *)value)->view == view) {
      uint32_t number = GPOINTER_TO_UINT(key);
      g_array_append_val(open, number);
    }
  for (guint i = 0; i < open->len; i++) {
    static const char *nothing[] = {"", NULL};
    // Below nought is no for a menu too, whose items are numbers.
    Message m = {.n = {g_array_index(open, uint32_t, i), -1}};
    answer(&m, nothing);
  }
  g_array_unref(open);
}

static void page_scale(Page *page, double scale) {
  if (scale > 0) wpe_toplevel_scale_changed(page->toplevel, scale);
}

static void page_free(gpointer data) {
  Page *page = data;
  ((YoreView *)page->wpe)->page = NULL;
  g_object_set_data(G_OBJECT(page->web), "yore-page", NULL);
  g_signal_handlers_disconnect_by_data(page->web, page);
  g_signal_handlers_disconnect_by_data(webkit_web_view_get_user_content_manager(page->web), page);
  if (page->location) g_source_remove(page->location);
  wpe_view_unmap(page->wpe);
  gpointer key = GUINT_TO_POINTER(page->id);
  pthread_mutex_lock(&lock);
  Picture *left = g_hash_table_lookup(waiting, key);
  g_hash_table_remove(waiting, key);
  pthread_mutex_unlock(&lock);
  if (left) picture_done(left);
  g_object_unref(page->web);
  g_free(page->origin), g_free(page->going), g_free(page->place), g_free(page->missing);
  g_free(page->apart);
  g_hash_table_unref(page->been);
  g_free(page);
}

/// Takes over the caller's reference to `web`, the only one: the page ends when
/// it is let go (page_free). (A view is not made with a floating one, as a
/// widget of GTK's is.)
static Page *page_new(uint32_t id, WebKitWebView *web, int flags, int width, int height, double scale) {
  Page *page = g_new0(Page, 1);
  page->been = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, g_free);
  page->id = id;
  page->flags = flags;
  page->web = web;
  page->wpe = webkit_web_view_get_wpe_view(page->web);
  page->toplevel = wpe_view_get_toplevel(page->wpe);
  ((YoreView *)page->wpe)->page = page;
  g_object_set_data(G_OBJECT(page->web), "yore-page", page);
  if (no_media) {
    WebKitUserContentManager *content = webkit_web_view_get_user_content_manager(page->web);
    webkit_user_content_manager_add_style_sheet(content, no_media);
    webkit_user_content_manager_add_script(content, no_audio);
  }
  const struct { const char *name; GCallback call; } signals[] = {
      {"notify::title", G_CALLBACK(on_title)},
      {"notify::uri", G_CALLBACK(on_location)},
      {"notify::estimated-load-progress", G_CALLBACK(on_progress)},
      {"load-changed", G_CALLBACK(on_load)},
      {"load-failed", G_CALLBACK(on_failed)},
      {"load-failed-with-tls-errors", G_CALLBACK(on_doubtful)},
      {"create", G_CALLBACK(on_create)},
      {"decide-policy", G_CALLBACK(on_policy)},
      {"context-menu", G_CALLBACK(on_context_menu)},
      {"show-option-menu", G_CALLBACK(on_menu)},
      {"script-dialog", G_CALLBACK(on_dialog)},
      {"authenticate", G_CALLBACK(on_authenticate)},
      {"run-file-chooser", G_CALLBACK(on_files)},
      {"permission-request", G_CALLBACK(on_permission)},
      {"web-process-terminated", G_CALLBACK(on_gone)},
      {"close", G_CALLBACK(on_close)},
      {"user-message-received", G_CALLBACK(on_user_message)},
  };
  for (size_t i = 0; i < G_N_ELEMENTS(signals); i++)
    g_signal_connect(page->web, signals[i].name, signals[i].call, page);
  g_hash_table_insert(pages, GUINT_TO_POINTER(id), page);
  page_scale(page, scale);
  wpe_toplevel_resize(page->toplevel, width, height);
  wpe_toplevel_state_changed(page->toplevel, WPE_TOPLEVEL_STATE_ACTIVE);
  wpe_view_map(page->wpe);
  return page;
}

/// What pages keep, shared by all but private ones; each of those has its own,
/// which goes with it. Made by the first page that needs it: an app that only
/// shows its own documents keeps nothing, and has no folder for it.
static WebKitNetworkSession *session_for(bool private) {
  if (!*data_folder) private = true;
  if (!private && session) return g_object_ref(session);
  WebKitNetworkSession *made =
      private ? webkit_network_session_new_ephemeral() : webkit_network_session_new(data_folder, cache_folder);
  g_signal_connect(made, "download-started", G_CALLBACK(on_download), NULL);
  if (private) return made;
  session = made;
  webkit_network_session_set_itp_enabled(made, TRUE);
  char *cookies = g_build_filename(data_folder, "cookies.sqlite", NULL);
  webkit_cookie_manager_set_persistent_storage(webkit_network_session_get_cookie_manager(made), cookies,
                                               WEBKIT_COOKIE_PERSISTENT_STORAGE_SQLITE);
  g_free(cookies);
  return g_object_ref(made);
}

/// Every connection of `kept` goes to a place where nobody listens, one to this computer too.
static void keep_offline(WebKitNetworkSession *kept) {
  WebKitNetworkProxySettings *nowhere = webkit_network_proxy_settings_new("http://127.0.0.1:1", NULL);
  webkit_network_session_set_proxy_settings(kept, WEBKIT_NETWORK_PROXY_MODE_CUSTOM, nowhere);
  webkit_network_proxy_settings_free(nowhere);
}

static void page_open(uint32_t id, const double *n, const char *policy, const char *bridge) {
  int flags = (int)n[3];
  WebKitNetworkSession *kept = session_for(flags & (FLAG_PRIVATE | FLAG_OFFLINE));
  if (flags & FLAG_OFFLINE) keep_offline(kept);
  WebKitWebView *web = g_object_new(
      WEBKIT_TYPE_WEB_VIEW, "display", display, "web-context", context, "network-session",
      kept, "settings",
      flags & FLAG_NO_SCRIPTS ? settings_no_scripts : settings, "default-content-security-policy",
      *policy ? policy : NULL, NULL);
  g_object_unref(kept);
  Page *page = page_new(id, web, flags, (int)n[0], (int)n[1], n[2]);
  if (!*bridge) return;
  WebKitUserContentManager *content = webkit_web_view_get_user_content_manager(web);
  g_signal_connect(content, "script-message-received::yore", G_CALLBACK(on_bridge), page);
  webkit_user_content_manager_register_script_message_handler(content, "yore", bridge_world);
  WebKitUserScript *script =
      webkit_user_script_new_for_world(bridge, WEBKIT_USER_CONTENT_INJECT_TOP_FRAME,
                                       WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START, bridge_world, NULL, NULL);
  webkit_user_content_manager_add_script(content, script);
  webkit_user_script_unref(script);
}

static guint32 now(void) { return (guint32)(g_get_monotonic_time() / 1000); }

static void page_pointer(Page *page, const double *n) {
  static const WPEEventType types[] = {WPE_EVENT_NONE,         WPE_EVENT_POINTER_DOWN,  WPE_EVENT_POINTER_UP,
                                       WPE_EVENT_POINTER_MOVE, WPE_EVENT_POINTER_ENTER, WPE_EVENT_POINTER_LEAVE};
  int kind = (int)n[0];
  if (kind < 1 || kind > 5) return;
  WPEEvent *event;
  if (kind <= 2) {
    guint button = (guint)n[3];
    guint presses =
        kind == 1 ? wpe_view_compute_press_count(page->wpe, n[1], n[2], button, now()) : 0;
    event = wpe_event_pointer_button_new(types[kind], page->wpe, WPE_INPUT_SOURCE_MOUSE, now(),
                                         (WPEModifiers)n[4], button, n[1], n[2], presses);
    if (kind == 2 && (button == WPE_BUTTON_PRIMARY || button == WPE_BUTTON_MIDDLE))
      page->press = g_get_monotonic_time();
  } else {
    event = wpe_event_pointer_move_new(types[kind], page->wpe, WPE_INPUT_SOURCE_MOUSE, now(),
                                       (WPEModifiers)n[4], n[1], n[2], 0, 0);
  }
  wpe_view_event(page->wpe, event);
  wpe_event_unref(event);
}

static void page_key(Page *page, const double *n) {
  guint key = (guint)n[2];
  if (n[0] && (key == WPE_KEY_Return || key == WPE_KEY_KP_Enter || key == WPE_KEY_ISO_Enter))
    page->press = g_get_monotonic_time();
  WPEEvent *event = wpe_event_keyboard_new(n[0] ? WPE_EVENT_KEYBOARD_KEY_DOWN : WPE_EVENT_KEYBOARD_KEY_UP,
                                           page->wpe, WPE_INPUT_SOURCE_KEYBOARD, now(), (WPEModifiers)n[3],
                                           (guint)n[1], key);
  wpe_view_event(page->wpe, event);
  wpe_event_unref(event);
}

static void page_preedit(Page *page, const double *n, const char *text) {
  YoreInput *input = g_object_get_data(G_OBJECT(page->wpe), "yore-input");
  if (!input) return;
  g_free(input->preedit);
  input->preedit = *text ? g_strdup(text) : NULL;
  input->caret = (guint)n[0];
  if (input->preedit && !input->composing) {
    input->composing = true;
    g_signal_emit_by_name(input, "preedit-started");
  }
  g_signal_emit_by_name(input, "preedit-changed");
  if (!input->preedit && input->composing) {
    input->composing = false;
    g_signal_emit_by_name(input, "preedit-finished");
  }
}

static void page_commit(Page *page, const char *text) {
  static const double none[NUMBERS];
  YoreInput *input = g_object_get_data(G_OBJECT(page->wpe), "yore-input");
  if (!input) return;
  if (input->composing) page_preedit(page, none, "");
  g_signal_emit_by_name(input, "committed", text);
}

static void hold_clipboard(const char *text) {
  g_free(clipboard_text);
  clipboard_text = g_strdup(text);
  GPtrArray *formats = g_ptr_array_new();
  g_ptr_array_add(formats, (gpointer)g_intern_static_string("text/plain;charset=utf-8"));
  g_ptr_array_add(formats, (gpointer)g_intern_static_string("text/plain"));
  g_ptr_array_add(formats, NULL);
  WPEClipboard *clipboard = ((YoreDisplay *)display)->clipboard;
  WPE_CLIPBOARD_GET_CLASS(clipboard)->changed(clipboard, formats, FALSE, NULL);
}

static void on_evaluated(GObject *object, GAsyncResult *result, gpointer data) {
  Evaluation *e = data;
  GError *error = NULL;
  JSCValue *value = webkit_web_view_evaluate_javascript_finish(WEBKIT_WEB_VIEW(object), result, &error);
  char *text = value ? jsc_value_to_string(value) : NULL;
  Message *m = message_new(EV_EVALUATED, e->view);
  m->n[0] = e->number;
  m->n[1] = value != NULL;
  field(m, value ? text : error ? error->message : NULL);
  emit(m);
  g_free(text);
  g_clear_object(&value);
  g_clear_error(&error);
  g_free(e);
}

static void theme(const double *n) {
  WPESettings *platform = wpe_display_get_settings(display);
  wpe_settings_set_boolean(platform, WPE_SETTING_DARK_MODE, n[0] != 0, WPE_SETTINGS_SOURCE_APPLICATION, NULL);
  wpe_settings_set_boolean(platform, WPE_SETTING_REDUCED_MOTION, n[1] != 0, WPE_SETTINGS_SOURCE_APPLICATION,
                           NULL);
}

static void perform(const Message *m, Page *page, const char **fields) {
  const double *n = m->n;
  switch ((enum Command)m->kind) {
    case DO_OPEN: return page_open(m->view, n, fields[0], fields[1] ? fields[1] : "");
    case DO_ANSWER: return answer(m, fields);
    case DO_RESPOND: return respond(m);
    case DO_THEME: return theme(n);
    default: break;
  }
  if (!page) return;
  switch ((enum Command)m->kind) {
    case DO_CLOSE:
      answer_none(m->view);
      g_hash_table_remove(pages, GUINT_TO_POINTER(m->view));
      break;
    case DO_LOAD: go(page, fields[0]); break;
    case DO_RELOAD:
      // Also what a page stands in for that did not come (DO_HTML).
      go_again(page, webkit_web_view_get_uri(page->web));
      if (n[0]) webkit_web_view_reload_bypass_cache(page->web);
      else webkit_web_view_reload(page->web);
      break;
    case DO_STOP:
      g_clear_pointer(&page->going, g_free);
      webkit_web_view_stop_loading(page->web);
      break;
    case DO_BACK: walk(page, webkit_back_forward_list_get_back_item(webkit_web_view_get_back_forward_list(page->web))); break;
    case DO_FORWARD: walk(page, webkit_back_forward_list_get_forward_item(webkit_web_view_get_back_forward_list(page->web))); break;
    case DO_RESIZE:
      page_scale(page, n[2]);
      wpe_toplevel_resize(page->toplevel, (int)n[0], (int)n[1]);
      break;
    case DO_SHOW: wpe_view_set_visible(page->wpe, n[0] != 0); break;
    case DO_FOCUS:
      if (n[0]) wpe_view_focus_in(page->wpe);
      else wpe_view_focus_out(page->wpe);
      break;
    case DO_POINTER: page_pointer(page, n); break;
    case DO_SCROLL: {
      WPEEvent *event = wpe_event_scroll_new(page->wpe, WPE_INPUT_SOURCE_MOUSE, now(), (WPEModifiers)n[4],
                                             n[2], n[3], n[5] != 0, n[6] != 0, n[0], n[1]);
      wpe_view_event(page->wpe, event);
      wpe_event_unref(event);
      break;
    }
    case DO_KEY: page_key(page, n); break;
    case DO_COMMIT: page_commit(page, fields[0]); break;
    case DO_PREEDIT: page_preedit(page, n, fields[0]); break;
    case DO_EDIT: webkit_web_view_execute_editing_command(page->web, fields[0]); break;
    case DO_PASTE:
      hold_clipboard(fields[0]);
      webkit_web_view_execute_editing_command(page->web, WEBKIT_EDITING_COMMAND_PASTE);
      break;
    case DO_EVALUATE: {
      Evaluation *e = g_new0(Evaluation, 1);
      e->view = m->view;
      e->number = n[0];
      webkit_web_view_evaluate_javascript(page->web, fields[0], -1, n[1] ? bridge_world : NULL, NULL, NULL, on_evaluated, e);
      break;
    }
    case DO_HTML: {
      const char *base = *fields[1] ? fields[1] : NULL;
      g_clear_pointer(&page->going, g_free);
      if (page->flags & FLAG_CONTENT) send_to(page, base ? base : "about:blank");
      g_clear_pointer(&page->missing, g_free);
      // The user may ask for it from there; but nothing leads to a file that
      // the page was not at.
      if (own(fields[2])) {
        page->missing = g_strdup(fields[2]);
        char *place = place_at(page, fields[2]);
        if (!place && !of_files(fields[2])) remember(page, fields[2], fields[2]);
        g_free(place);
      }
      if (*fields[2]) webkit_web_view_load_alternate_html(page->web, fields[0], fields[2], base);
      else webkit_web_view_load_html(page->web, fields[0], base);
      break;
    }
    case DO_BACKGROUND: {
      WebKitColor color = {n[0], n[1], n[2], n[3]};
      webkit_web_view_set_background_color(page->web, &color);
      break;
    }
    case DO_DOWNLOAD: webkit_web_view_download_uri(page->web, fields[0]); break;
    default: break;
  }
}

static gboolean run_command(gpointer data) {
  Message *m = data;
  Page *page = g_hash_table_lookup(pages, GUINT_TO_POINTER(m->view));
  // The fields as strings, with an empty one and an end after the last.
  GPtrArray *fields = g_ptr_array_new();
  if (m->kind != DO_RESPOND)
    for (guint at = 0; at < m->text->len; at += strlen((char *)m->text->data + at) + 1)
      g_ptr_array_add(fields, m->text->data + at);
  if (!fields->len) g_ptr_array_add(fields, "");
  g_ptr_array_add(fields, NULL);
  perform(m, page, (const char **)fields->pdata);
  g_ptr_array_unref(fields);
  return G_SOURCE_REMOVE;
}

// --- The thread -------------------------------------------------------------

typedef struct { char *data, *cache, *modules, *schemes, *languages, *primary, *render, *no_media; uint32_t *codes; uint64_t *modifiers; uint32_t formats; } Options;

static void begin(const Options *options) {
  GError *error = NULL;
  YoreDisplay *yore = g_object_new(yore_display_get_type(), NULL);
  display = WPE_DISPLAY(yore);
  yore->clipboard = g_object_new(yore_clipboard_get_type(), "display", yore, NULL);
  if (*options->render) {
    yore->device = wpe_drm_device_new(*options->primary ? options->primary : NULL, options->render);
    WPEBufferFormatsBuilder *builder = wpe_buffer_formats_builder_new(yore->device);
    wpe_buffer_formats_builder_append_group(builder, NULL, WPE_BUFFER_FORMAT_USAGE_RENDERING);
    for (uint32_t i = 0; i < options->formats; i++)
      wpe_buffer_formats_builder_append_format(builder, options->codes[i], options->modifiers[i]);
    yore->formats = wpe_buffer_formats_builder_end(builder);
  }
  bool ok = wpe_display_connect(display, &error);
  if (ok) {
    wpe_display_set_primary(display);
    context = webkit_web_context_new();
    if (*options->modules)
      webkit_web_context_set_web_process_extensions_directory(context, options->modules);
    char **languages = g_strsplit(options->languages, "\n", -1);
    if (*languages) webkit_web_context_set_preferred_languages(context, (const char *const *)languages);
    g_strfreev(languages);
    WebKitSecurityManager *security = webkit_web_context_get_security_manager(context);
    own_schemes = g_strsplit(options->schemes, "\n", -1);
    for (char **scheme = own_schemes; *scheme && **scheme; scheme++) {
      // Marked with "!": files of this computer, which only their own pages reach.
      bool local = **scheme == '!';
      if (local) memmove(*scheme, *scheme + 1, strlen(*scheme));
      webkit_web_context_register_uri_scheme(context, *scheme, on_request, NULL, NULL);
      webkit_security_manager_register_uri_scheme_as_secure(security, *scheme);
      if (local) webkit_security_manager_register_uri_scheme_as_local(security, *scheme);
      else webkit_security_manager_register_uri_scheme_as_cors_enabled(security, *scheme);
    }
    webkit_web_context_set_web_process_extensions_initialization_user_data(
        context, g_variant_new_strv((const char *const *)own_schemes, -1));
    data_folder = options->data, cache_folder = options->cache;
    // A page that plays where GStreamer has nothing to play with ends.
    gboolean media = !*options->no_media;
    settings = webkit_settings_new_with_settings("enable-media", media, NULL);
    settings_no_scripts =
        webkit_settings_new_with_settings("enable-media", media, "enable-javascript-markup", FALSE, NULL);
    if (!media) {
      no_media = webkit_user_style_sheet_new(options->no_media, WEBKIT_USER_CONTENT_INJECT_ALL_FRAMES,
                                             WEBKIT_USER_STYLE_LEVEL_USER, NULL, NULL);
      no_audio = webkit_user_script_new(no_audio_source, WEBKIT_USER_CONTENT_INJECT_ALL_FRAMES,
                                        WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START, NULL, NULL);
    }
  }
  pthread_mutex_lock(&lock);
  state = ok ? 1 : -1;
  if (error) failure = g_strdup(error->message);
  pthread_cond_broadcast(&started);
  pthread_mutex_unlock(&lock);
  g_clear_error(&error);
}

static void *run(void *data) {
  Options *options = data;
  pages = g_hash_table_new_full(NULL, NULL, NULL, page_free);
  questions = g_hash_table_new_full(NULL, NULL, NULL, question_free);
  requests = g_hash_table_new_full(NULL, NULL, NULL, g_object_unref);
  waiting = g_hash_table_new(NULL, NULL);
  taken = g_hash_table_new(NULL, NULL);
  newest = g_hash_table_new(NULL, NULL);
  unfinished = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, NULL);
  begin(options);
  if (state == 1) g_main_loop_run(g_main_loop_new(NULL, FALSE));
  return NULL;
}

// --- What engine.ts calls, on the app's own thread --------------------------

/// Runs on the web thread, after what was posted before it.
static void post(GSourceFunc run, gpointer data, GDestroyNotify free) {
  GSource *source = g_idle_source_new();
  g_source_set_priority(source, G_PRIORITY_DEFAULT);
  g_source_set_callback(source, run, data, free);
  g_source_attach(source, NULL);
  g_source_unref(source);
}

/// Starts the engine, once in a process; `woken_by` is called on any thread
/// when there is something new to read, and not again until it is read.
/// `text` has fields: where data and cache go (empty: nothing is kept), the
/// folder of process.c's module, the schemes the app answers, languages, the
/// GPU's two device files (empty: pictures in memory), and the style of films in
/// pages that play none (empty: they do).
/// `formats` has, for each format the app shows, its fourcc and its modifier's
/// halves. Null, or why it did not start.
API const char *yore_web_start(void (*woken_by)(void), const char *text, const uint32_t *formats,
                               uint32_t count) {
  if (wake) return "the web engine runs already";
  // WebKit heeds this one, and nothing turns its sandbox off here.
  unsetenv("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS");
  wake = woken_by;
  Options *options = g_new0(Options, 1);
  char **into[] = {&options->data,      &options->cache,   &options->modules, &options->schemes,
                   &options->languages, &options->primary, &options->render,
                   &options->no_media};
  for (size_t i = 0; i < G_N_ELEMENTS(into); i++) {
    *into[i] = g_strdup(text);
    text += strlen(text) + 1;
  }
  options->formats = count;
  options->codes = g_new(uint32_t, count + 1);
  options->modifiers = g_new(uint64_t, count + 1);
  for (uint32_t i = 0; i < count; i++) {
    options->codes[i] = formats[i * 3];
    options->modifiers[i] = formats[i * 3 + 1] | (uint64_t)formats[i * 3 + 2] << 32;
  }
  pthread_t thread;
  if (pthread_create(&thread, NULL, run, options)) return "no thread for the web engine";
  pthread_setname_np(thread, "yore-web");
  pthread_detach(thread);
  pthread_mutex_lock(&lock);
  while (!state) pthread_cond_wait(&started, &lock);
  pthread_mutex_unlock(&lock);
  return state == 1 ? NULL : failure ? failure : "the web engine did not start";
}

/// Posts a command to page `view`: NUMBERS numbers, and `length` bytes of
/// fields that end in a zero byte.
API void yore_web_send(uint32_t kind, uint32_t view, const double *numbers, const uint8_t *text,
                       uint32_t length) {
  Message *m = message_new(kind, view);
  memcpy(m->n, numbers, sizeof m->n);
  if (length) g_byte_array_append(m->text, text, length);
  post(run_command, m, (GDestroyNotify)message_free);
}

/// The next event: its kind, page and numbers in `values` (2 + NUMBERS), and
/// its fields in `text`. The fields' length, or -1 when there is none. An
/// event longer than `capacity` stays, to be read again with more room.
API int32_t yore_web_next(double *values, uint8_t *text, uint32_t capacity) {
  pthread_mutex_lock(&lock);
  Message *m = g_queue_peek_head(&events);
  if (!m) woken = false;
  int32_t length = m ? (int32_t)m->text->len : -1;
  // One that has no room stays, and a newer one may take its place at once.
  bool took = m && (uint32_t)length <= capacity;
  if (took) {
    g_queue_pop_head(&events);
    gpointer key = once(m);
    if (key) g_hash_table_remove(newest, key);
    if (m->kind == EV_CONSOLE) lines--;
  }
  pthread_mutex_unlock(&lock);
  if (!took) return length;
  values[0] = m->kind;
  values[1] = m->view;
  memcpy(values + 2, m->n, sizeof m->n);
  if (length) memcpy(text, m->text->data, length);
  message_free(m);
  return length;
}

/// Takes page `view`'s waiting picture and returns its number, or 0. `out`:
/// width, height, what changed (x, y, width, height), then what it is.
///   In memory (out[6] is 1): bytes a row, and where they are. BGRA.
///   On the GPU (2): its fourcc, its modifier's halves, how many planes, and
///   each one's descriptor, offset and bytes a row.
/// It is the app's until yore_web_frame_done.
API uint32_t yore_web_frame(uint32_t view, double *out) {
  gpointer key = GUINT_TO_POINTER(view);
  pthread_mutex_lock(&lock);
  Picture *picture = g_hash_table_lookup(waiting, key);
  uint32_t number = 0;
  if (picture) {
    g_hash_table_remove(waiting, key);
    number = next_picture++;
    g_hash_table_insert(taken, GUINT_TO_POINTER(number), picture);
  }
  pthread_mutex_unlock(&lock);
  if (!picture) return 0;
  WPEBuffer *buffer = picture->buffer;
  out[0] = wpe_buffer_get_width(buffer);
  out[1] = wpe_buffer_get_height(buffer);
  out[2] = picture->damage.x, out[3] = picture->damage.y;
  out[4] = picture->damage.width, out[5] = picture->damage.height;
  out[6] = 0;
  if (WPE_IS_BUFFER_SHM(buffer)) {
    WPEBufferSHM *memory = WPE_BUFFER_SHM(buffer);
    out[6] = 1;
    out[7] = wpe_buffer_shm_get_stride(memory);
    out[8] = (double)(uintptr_t)g_bytes_get_data(wpe_buffer_shm_get_data(memory), NULL);
  } else if (WPE_IS_BUFFER_DMA_BUF(buffer)) {
    WPEBufferDMABuf *shared = WPE_BUFFER_DMA_BUF(buffer);
    uint64_t modifier = wpe_buffer_dma_buf_get_modifier(shared);
    uint32_t planes = MIN(wpe_buffer_dma_buf_get_n_planes(shared), 4);
    out[6] = 2;
    out[7] = wpe_buffer_dma_buf_get_format(shared);
    out[8] = (double)(uint32_t)modifier, out[9] = (double)(uint32_t)(modifier >> 32);
    out[10] = planes;
    for (uint32_t i = 0; i < planes; i++) {
      out[11 + i * 3] = wpe_buffer_dma_buf_get_fd(shared, i);
      out[12 + i * 3] = wpe_buffer_dma_buf_get_offset(shared, i);
      out[13 + i * 3] = wpe_buffer_dma_buf_get_stride(shared, i);
    }
  }
  return number;
}

/// Picture `number` is on the screen: the page may draw the next.
API void yore_web_frame_shown(uint32_t number) {
  pthread_mutex_lock(&lock);
  Picture *picture = g_hash_table_lookup(taken, GUINT_TO_POINTER(number));
  pthread_mutex_unlock(&lock);
  if (picture) post(picture_shown, picture, NULL);
}

/// The app reads picture `number` no more. After yore_web_frame_shown.
API void yore_web_frame_done(uint32_t number) {
  gpointer key = GUINT_TO_POINTER(number);
  pthread_mutex_lock(&lock);
  Picture *picture = g_hash_table_lookup(taken, key);
  g_hash_table_remove(taken, key);
  pthread_mutex_unlock(&lock);
  if (picture) post(picture_done, picture, NULL);
}

/// The process ends, and downloads with it: what there is of those that are not
/// complete goes. WebKit writes beside the place it was given, and has no time
/// left to clean up itself. A complete one stays, wherever it is.
API void yore_web_end(void) {
  pthread_mutex_lock(&lock);
  GHashTableIter each;
  gpointer path;
  g_hash_table_iter_init(&each, unfinished);
  while (g_hash_table_iter_next(&each, &path, NULL)) {
    char *part = g_strdup_printf("%s.wkdownload", (const char *)path);
    unlink(path), unlink(part);
    g_free(part);
  }
  g_hash_table_remove_all(unfinished);
  pthread_mutex_unlock(&lock);
}
