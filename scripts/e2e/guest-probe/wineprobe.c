/*
 * wineprobe.exe — guest-side Win32/MSAA introspection probe (TEST TOOL).
 *
 * Runs INSIDE the BoxedWine guest (Wine 11.0) to answer one question the host
 * cannot: what does the accessibility tree of a real Win32 app actually look
 * like under Wine, and can a harness target controls by name instead of by
 * guessed pixel offsets?
 *
 * Why this exists (#859): driving mIRC by hardcoded coordinates is fragile and
 * — worse — gives no way to tell "the click missed" from "the guest is frozen".
 * MSAA exposes menu items and list/tree items, which are NOT HWNDs and are
 * therefore invisible to EnumWindows, and it reports screen rects we can feed
 * back into the REAL host->guest input path.
 *
 * SCOPE: this is a test artifact, not shipped code. It is launched only by the
 * e2e harness, which supplies it as app-zip bytes at boot. Nothing in the
 * emulator, the wineyore driver, or the pc app layer knows it exists — the
 * no-app-specific-hacks rule (.claude/rules/wine.md) is about SHIPPED code
 * detecting/driving a guest program; a test tool that drives an app the way a
 * user would is exactly what a harness is for.
 *
 * IMPORTANT: this probe OBSERVES. It must never actuate the app under test via
 * PostMessage/BM_CLICK — the harness clicks through the genuine host->guest
 * INPUT path so that path stays under test. The one exception is CreateProcess
 * to launch the target, which is just "start the program".
 *
 * Output: line-oriented on stdout, every line prefixed PROBE| so the harness can
 * scrape it out of the emulator's console stream without ambiguity.
 *
 * Build: scripts/e2e/guest-probe/build.sh (i686-w64-mingw32-gcc).
 */

#include <windows.h>
#include <oleacc.h>
#include <stdio.h>
#include <string.h>

#define P(...)                  \
  do {                          \
    printf("PROBE|" __VA_ARGS__); \
    printf("\n");               \
    fflush(stdout);             \
  } while (0)

static DWORD g_target_pid = 0;
static int g_nodes = 0;
static unsigned long g_ini_hash = 0;
static int g_ini_seen = 0;
static int g_options_seen = 0;

/* ---------- small helpers ---------- */

/* BSTR (UTF-16) -> a printable ASCII-ish buffer. Keeps output greppable. */
static void bstr_to_ascii(BSTR b, char *out, int outlen) {
  int i = 0;
  if (!b) {
    out[0] = '\0';
    return;
  }
  for (; b[i] && i < outlen - 1; i++) {
    WCHAR c = b[i];
    out[i] = (c >= 32 && c < 127) ? (char)c : '?';
  }
  out[i] = '\0';
}

static const char *vt_name(VARTYPE vt) {
  switch (vt) {
    case VT_I4: return "I4";
    case VT_DISPATCH: return "DISPATCH";
    case VT_EMPTY: return "EMPTY";
    default: return "OTHER";
  }
}

/* ---------- HWND tree (the EnumWindows view, for comparison) ---------- */

static BOOL CALLBACK enum_child_cb(HWND hwnd, LPARAM lparam) {
  char cls[256], txt[256];
  RECT r;
  int depth = (int)lparam;
  cls[0] = txt[0] = '\0';
  GetClassNameA(hwnd, cls, sizeof(cls));
  GetWindowTextA(hwnd, txt, sizeof(txt));
  if (!GetWindowRect(hwnd, &r)) memset(&r, 0, sizeof(r));
  P("HWND depth=%d hwnd=%p cls=\"%s\" text=\"%s\" rect=%ld,%ld,%ld,%ld vis=%d", depth, (void *)hwnd,
    cls, txt, r.left, r.top, r.right, r.bottom, IsWindowVisible(hwnd) ? 1 : 0);
  EnumChildWindows(hwnd, enum_child_cb, depth + 1);
  return TRUE;
}

/* ---------- menus (HMENU items are not HWNDs) ---------- */

static void dump_menu(HMENU menu, int depth) {
  int n, i;
  if (!menu) return;
  n = GetMenuItemCount(menu);
  if (n < 0) return;
  for (i = 0; i < n; i++) {
    char buf[256];
    MENUITEMINFOA mii;
    buf[0] = '\0';
    GetMenuStringA(menu, i, buf, sizeof(buf), MF_BYPOSITION);
    memset(&mii, 0, sizeof(mii));
    mii.cbSize = sizeof(mii);
    mii.fMask = MIIM_ID | MIIM_SUBMENU | MIIM_STATE;
    GetMenuItemInfoA(menu, i, TRUE, &mii);
    P("MENU depth=%d pos=%d id=%u text=\"%s\" sub=%d state=0x%lx", depth, i, (unsigned)mii.wID, buf,
      mii.hSubMenu ? 1 : 0, (unsigned long)mii.fState);
    if (mii.hSubMenu) dump_menu(mii.hSubMenu, depth + 1);
  }
}

/* ---------- MSAA tree ---------- */

static void dump_acc(IAccessible *acc, VARIANT self, int depth, int maxdepth) {
  BSTR bname = NULL;
  VARIANT vrole, vstate;
  char name[256];
  long l = 0, t = 0, w = 0, h = 0;
  HRESULT hr;
  long count = 0;
  char roletext[128];

  if (!acc || depth > maxdepth) return;
  g_nodes++;

  name[0] = '\0';
  hr = acc->lpVtbl->get_accName(acc, self, &bname);
  if (hr == S_OK && bname) {
    bstr_to_ascii(bname, name, sizeof(name));
    SysFreeString(bname);
  }

  VariantInit(&vrole);
  roletext[0] = '\0';
  if (acc->lpVtbl->get_accRole(acc, self, &vrole) == S_OK && vrole.vt == VT_I4) {
    UINT got = GetRoleTextA((DWORD)vrole.lVal, roletext, sizeof(roletext));
    if (!got) snprintf(roletext, sizeof(roletext), "role#%ld", vrole.lVal);
  } else {
    snprintf(roletext, sizeof(roletext), "?");
  }

  VariantInit(&vstate);
  acc->lpVtbl->get_accState(acc, self, &vstate);

  if (acc->lpVtbl->accLocation(acc, &l, &t, &w, &h, self) != S_OK) {
    l = t = w = h = -1;
  }

  P("ACC depth=%d child=%s role=\"%s\" name=\"%s\" rect=%ld,%ld,%ldx%ld state=0x%lx", depth,
    self.vt == VT_I4 && self.lVal == CHILDID_SELF ? "SELF" : "ID", roletext, name, l, t, w, h,
    vstate.vt == VT_I4 ? (unsigned long)vstate.lVal : 0UL);

  VariantClear(&vrole);
  VariantClear(&vstate);

  /* Children only make sense for the SELF node of an object. */
  if (!(self.vt == VT_I4 && self.lVal == CHILDID_SELF)) return;

  hr = acc->lpVtbl->get_accChildCount(acc, &count);
  if (hr != S_OK || count <= 0) return;
  if (count > 256) count = 256; /* guard runaway trees */

  {
    VARIANT *kids = (VARIANT *)calloc((size_t)count, sizeof(VARIANT));
    long got = 0;
    if (!kids) return;
    hr = AccessibleChildren(acc, 0, count, kids, &got);
    if (hr == S_OK || hr == S_FALSE) {
      long i;
      for (i = 0; i < got; i++) {
        if (kids[i].vt == VT_DISPATCH && kids[i].pdispVal) {
          IAccessible *child = NULL;
          if (kids[i].pdispVal->lpVtbl->QueryInterface(kids[i].pdispVal, &IID_IAccessible,
                                                       (void **)&child) == S_OK &&
              child) {
            VARIANT cs;
            VariantInit(&cs);
            cs.vt = VT_I4;
            cs.lVal = CHILDID_SELF;
            dump_acc(child, cs, depth + 1, maxdepth);
            child->lpVtbl->Release(child);
          }
        } else if (kids[i].vt == VT_I4) {
          /* A simple element: no object of its own, addressed by child id. */
          dump_acc(acc, kids[i], depth + 1, maxdepth);
        } else {
          P("ACC depth=%d UNEXPECTED vt=%s", depth + 1, vt_name(kids[i].vt));
        }
        VariantClear(&kids[i]);
      }
    } else {
      P("ACC depth=%d AccessibleChildren FAILED hr=0x%lx count=%ld", depth, (unsigned long)hr,
        count);
    }
    free(kids);
  }
}

static void dump_acc_for_window(HWND hwnd, DWORD objid, const char *label) {
  IAccessible *acc = NULL;
  HRESULT hr = AccessibleObjectFromWindow(hwnd, objid, &IID_IAccessible, (void **)&acc);
  P("ACCROOT %s hwnd=%p objid=0x%lx hr=0x%lx", label, (void *)hwnd, (unsigned long)objid,
    (unsigned long)hr);
  if (hr == S_OK && acc) {
    VARIANT self;
    VariantInit(&self);
    self.vt = VT_I4;
    self.lVal = CHILDID_SELF;
    dump_acc(acc, self, 0, 12);
    acc->lpVtbl->Release(acc);
  }
}

/* ---------- liveness oracles ---------- */

static void probe_liveness(HWND hwnd) {
  DWORD_PTR res = 0;
  DWORD t0, dt;
  LRESULT ok;
  GUITHREADINFO gti;

  t0 = GetTickCount();
  ok = SendMessageTimeoutA(hwnd, WM_NULL, 0, 0, SMTO_ABORTIFHUNG, 2000, &res);
  dt = GetTickCount() - t0;
  /* `t` is the GUEST's own clock at sample time. Console output reaches the
   * host through the page's main thread, so during a host stall every line
   * queues and arrives in one burst afterwards — host-side arrival timestamps
   * cannot tell "the guest kept running" from "the guest was frozen too".
   * The guest clock can: evenly spaced ticks across a host stall prove the VM
   * never stopped, which is the whole 2x2 verdict (#859). */
  P("PUMP t=%lu hwnd=%p wm_null_ok=%d ms=%lu", (unsigned long)t0, (void *)hwnd, ok ? 1 : 0,
    (unsigned long)dt);

  memset(&gti, 0, sizeof(gti));
  gti.cbSize = sizeof(gti);
  if (GetGUIThreadInfo(0, &gti)) {
    P("GUI flags=0x%lx active=%p focus=%p capture=%p menuowner=%p", (unsigned long)gti.flags,
      (void *)gti.hwndActive, (void *)gti.hwndFocus, (void *)gti.hwndCapture,
      (void *)gti.hwndMenuOwner);
  } else {
    P("GUI unavailable err=%lu", (unsigned long)GetLastError());
  }
}

/* mIRC stores most UI preferences as undocumented comma-separated bitfields.
 * Snapshot the file from INSIDE the guest whenever it changes so investigations
 * can compare mIRC's own output instead of guessing those fields. The probe and
 * target live beside one another in the app mount, so resolve the INI from the
 * probe's executable directory rather than relying on Wine's working directory. */
static void dump_mirc_ini_if_changed(void) {
  char self[MAX_PATH];
  char ini_path[MAX_PATH * 2];
  char *slash;
  FILE *f;
  unsigned char buf[16384];
  size_t n, i, start;
  unsigned long hash = 2166136261UL;

  self[0] = '\0';
  if (!GetModuleFileNameA(NULL, self, sizeof(self))) return;
  slash = strrchr(self, '\\');
  if (!slash) return;
  *slash = '\0';
  snprintf(ini_path, sizeof(ini_path), "%s\\mirc.ini", self);
  f = fopen(ini_path, "rb");
  if (!f) return;
  n = fread(buf, 1, sizeof(buf) - 1, f);
  fclose(f);
  for (i = 0; i < n; i++) {
    hash ^= buf[i];
    hash *= 16777619UL;
  }
  if (g_ini_seen && hash == g_ini_hash) return;
  g_ini_seen = 1;
  g_ini_hash = hash;

  P("INI BEGIN bytes=%lu hash=%08lx", (unsigned long)n, hash);
  start = 0;
  for (i = 0; i <= n; i++) {
    if (i == n || buf[i] == '\r' || buf[i] == '\n') {
      if (i > start) {
        char line[1024];
        size_t len = i - start;
        size_t j;
        if (len >= sizeof(line)) len = sizeof(line) - 1;
        for (j = 0; j < len; j++) {
          unsigned char c = buf[start + j];
          line[j] = (c >= 32 && c < 127) ? (char)c : '?';
        }
        line[len] = '\0';
        P("INI %s", line);
      }
      while (i + 1 < n && (buf[i + 1] == '\r' || buf[i + 1] == '\n')) i++;
      start = i + 1;
    }
  }
  P("INI END");
}

static BOOL CALLBACK find_options_cb(HWND hwnd, LPARAM lparam) {
  char text[256];
  DWORD pid = 0;
  (void)lparam;
  GetWindowThreadProcessId(hwnd, &pid);
  if (pid != g_target_pid || !IsWindowVisible(hwnd)) return TRUE;
  text[0] = '\0';
  GetWindowTextA(hwnd, text, sizeof(text));
  if (!strstr(text, "Options")) return TRUE;
  P("OPTIONS hwnd=%p text=\"%s\"", (void *)hwnd, text);
  enum_child_cb(hwnd, 0);
  dump_acc_for_window(hwnd, OBJID_CLIENT, "OPTIONS_CLIENT");
  g_options_seen = 1;
  return FALSE;
}

/* ---------- target discovery ---------- */

static HWND g_found = NULL;

static BOOL CALLBACK find_top_cb(HWND hwnd, LPARAM lparam) {
  DWORD pid = 0;
  (void)lparam;
  GetWindowThreadProcessId(hwnd, &pid);
  if (pid == g_target_pid && IsWindowVisible(hwnd) && !GetParent(hwnd)) {
    RECT r;
    if (GetWindowRect(hwnd, &r) && (r.right - r.left) > 80 && (r.bottom - r.top) > 60) {
      g_found = hwnd;
      return FALSE;
    }
  }
  return TRUE;
}

/* Dump EVERY visible top-level window, whatever the pid. "no window for our
 * pid" is ambiguous on its own — the app may have died, or Wine may have
 * re-launched it under a different pid. Listing what actually exists tells
 * those apart without another 10-minute run. */
static BOOL CALLBACK enum_all_top_cb(HWND hwnd, LPARAM lparam) {
  DWORD pid = 0;
  char cls[128], txt[128];
  RECT r;
  (void)lparam;
  if (!IsWindowVisible(hwnd)) return TRUE;
  GetWindowThreadProcessId(hwnd, &pid);
  cls[0] = txt[0] = '\0';
  GetClassNameA(hwnd, cls, sizeof(cls));
  GetWindowTextA(hwnd, txt, sizeof(txt));
  if (!GetWindowRect(hwnd, &r)) memset(&r, 0, sizeof(r));
  P("TOPWIN pid=%lu hwnd=%p cls=\"%s\" text=\"%s\" rect=%ld,%ld,%ld,%ld parent=%p",
    (unsigned long)pid, (void *)hwnd, cls, txt, r.left, r.top, r.right, r.bottom,
    (void *)GetParent(hwnd));
  return TRUE;
}

static HWND wait_for_main_window(DWORD timeout_ms, HANDLE proc) {
  DWORD waited = 0;
  while (waited < timeout_ms) {
    g_found = NULL;
    EnumWindows(find_top_cb, 0);
    if (g_found) return g_found;
    /* Did the target simply die? An exited process explains a missing window
     * completely, and its exit code usually says why. */
    if (proc) {
      DWORD code = 0;
      if (GetExitCodeProcess(proc, &code) && code != STILL_ACTIVE) {
        P("TARGET EXITED code=%lu after %lums", (unsigned long)code, (unsigned long)waited);
        return NULL;
      }
    }
    Sleep(250);
    waited += 250;
    /* Say something every 10s. A silent probe that later reports FATAL is
     * indistinguishable from a probe that never ran — and under a software
     * rasterizer the guest can take minutes to paint its first window, which
     * is exactly how a 20s default made a healthy run look like a failure. */
    if (waited % 10000 == 0) {
      P("WAITING %lums for a window on pid=%lu", (unsigned long)waited,
        (unsigned long)g_target_pid);
      EnumWindows(enum_all_top_cb, 0);
    }
  }
  return NULL;
}

/* ---------- main ---------- */

int main(int argc, char **argv) {
  const char *target = "mirc.exe";
  STARTUPINFOA si;
  PROCESS_INFORMATION pi;
  HWND hwnd;
  int i;
  int settle_ms = 300000; /* software-GL guests take minutes to first paint */

  for (i = 1; i < argc; i++) {
    if (!strncmp(argv[i], "--target=", 9)) target = argv[i] + 9;
    else if (!strncmp(argv[i], "--settle=", 9)) settle_ms = atoi(argv[i] + 9);
  }

  P("START target=%s settle=%d", target, settle_ms);
  P("OSVER %lu", (unsigned long)GetVersion());

  if (FAILED(CoInitialize(NULL))) P("WARN CoInitialize failed");

  /* Report where we are: if CreateProcess can't find the target, the cwd is
   * usually why, and the harness needs to see that rather than guess. */
  {
    char cwd[MAX_PATH], self[MAX_PATH];
    cwd[0] = self[0] = '\0';
    GetCurrentDirectoryA(sizeof(cwd), cwd);
    GetModuleFileNameA(NULL, self, sizeof(self));
    P("CWD \"%s\" SELF \"%s\"", cwd, self);
  }

  /* CreateProcessA may MODIFY lpCommandLine in place, so it must never be a
   * string literal (that is an access violation, not a style nit). Copy, and
   * fall back to the directory the probe itself was loaded from — Wine's cwd
   * for an app-zip launch is not guaranteed to be C:\files. */
  {
    char cmd[MAX_PATH * 2];
    int launched = 0;
    int attempt;
    for (attempt = 0; attempt < 2 && !launched; attempt++) {
      if (attempt == 0) {
        snprintf(cmd, sizeof(cmd), "%s", target);
      } else {
        char self[MAX_PATH];
        char *slash;
        self[0] = '\0';
        GetModuleFileNameA(NULL, self, sizeof(self));
        slash = strrchr(self, '\\');
        if (!slash) break;
        *slash = '\0';
        snprintf(cmd, sizeof(cmd), "%s\\%s", self, target);
      }
      memset(&si, 0, sizeof(si));
      si.cb = sizeof(si);
      memset(&pi, 0, sizeof(pi));
      if (CreateProcessA(NULL, cmd, NULL, NULL, FALSE, 0, NULL, NULL, &si, &pi)) {
        P("LAUNCH ok via \"%s\"", cmd);
        launched = 1;
      } else {
        P("LAUNCH failed \"%s\" err=%lu", cmd, (unsigned long)GetLastError());
      }
    }
    if (!launched) {
      P("FATAL CreateProcess(%s) failed", target);
      return 2;
    }
  }
  g_target_pid = pi.dwProcessId;
  P("LAUNCHED pid=%lu", (unsigned long)g_target_pid);

  hwnd = wait_for_main_window((DWORD)settle_ms, pi.hProcess);
  if (!hwnd) {
    P("FATAL no top-level window for pid=%lu within %dms", (unsigned long)g_target_pid, settle_ms);
    return 3;
  }
  {
    char cls[256], txt[256];
    cls[0] = txt[0] = '\0';
    GetClassNameA(hwnd, cls, sizeof(cls));
    GetWindowTextA(hwnd, txt, sizeof(txt));
    P("MAINWIN hwnd=%p cls=\"%s\" text=\"%s\"", (void *)hwnd, cls, txt);
  }

  /* Give the app a moment to finish building its UI (nag dialog etc). */
  Sleep(3000);

  P("SECTION hwnd-tree");
  enum_child_cb(hwnd, 0);

  P("SECTION menus");
  dump_menu(GetMenu(hwnd), 0);

  P("SECTION msaa-window");
  dump_acc_for_window(hwnd, OBJID_WINDOW, "OBJID_WINDOW");
  P("SECTION msaa-client");
  dump_acc_for_window(hwnd, OBJID_CLIENT, "OBJID_CLIENT");
  P("SECTION msaa-menubar");
  dump_acc_for_window(hwnd, OBJID_MENU, "OBJID_MENU");

  /* Any other visible top-levels (the shareware nag is its own dialog). */
  P("SECTION other-toplevels");
  {
    HWND w = GetTopWindow(NULL);
    int n = 0;
    while (w && n < 40) {
      DWORD pid = 0;
      GetWindowThreadProcessId(w, &pid);
      if (pid == g_target_pid && w != hwnd && IsWindowVisible(w)) {
        char cls[256], txt[256];
        cls[0] = txt[0] = '\0';
        GetClassNameA(w, cls, sizeof(cls));
        GetWindowTextA(w, txt, sizeof(txt));
        P("TOPLEVEL hwnd=%p cls=\"%s\" text=\"%s\"", (void *)w, cls, txt);
        dump_acc_for_window(w, OBJID_CLIENT, "OTHER_CLIENT");
      }
      w = GetNextWindow(w, GW_HWNDNEXT);
      n++;
    }
  }

  P("SECTION liveness");
  probe_liveness(hwnd);

  P("DONE nodes=%d", g_nodes);

  /* Stay alive so the harness can keep polling liveness while it drives the
   * app through the real input path. */
  for (;;) {
    Sleep(1000);
    probe_liveness(hwnd);
    dump_mirc_ini_if_changed();
    if (!g_options_seen) EnumWindows(find_options_cb, 0);
  }
  /* not reached */
}
