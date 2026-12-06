/*
 * hlpview.exe — tiny Win32 stub that opens a .hlp via WinHelpA and pumps
 * messages until the help window closes (berrry-wine's in-process help
 * viewer). Used by pc's Wine app when the user double-clicks a .hlp in Filer.
 *
 * Rebuild (from repo root):
 *   bash js/apps/berrrywine/bin/build.sh
 *
 * Lookup order for the help file:
 *   1. WinMain lpCmdLine (first argument — path or bare name)
 *   2. The first C:\*.hlp next to this exe (siblings mapped as C:\ by Wine)
 */
#include <windows.h>

static int copy_arg(char *dst, int dstLen, const char *s) {
  int i = 0;
  while (*s == ' ') s++;
  if (*s == '"') {
    s++;
    while (*s && *s != '"' && i < dstLen - 1) dst[i++] = *s++;
  } else {
    while (*s && *s != ' ' && i < dstLen - 1) dst[i++] = *s++;
  }
  dst[i] = 0;
  return i;
}

static int find_first_hlp(char *dst, int dstLen) {
  WIN32_FIND_DATAA fd;
  HANDLE h = FindFirstFileA("C:\\*.hlp", &fd);
  int n;
  if (h == INVALID_HANDLE_VALUE) return 0;
  n = wsprintfA(dst, "C:\\%s", fd.cFileName);
  FindClose(h);
  return n > 0 && n < dstLen;
}

int WINAPI WinMain(HINSTANCE hInstance, HINSTANCE hPrev, LPSTR lpCmdLine, int nShow) {
  char path[MAX_PATH];
  MSG msg;

  (void)hInstance;
  (void)hPrev;
  (void)nShow;

  path[0] = 0;
  if (lpCmdLine && lpCmdLine[0]) {
    copy_arg(path, MAX_PATH, lpCmdLine);
  }
  if (!path[0] && !find_first_hlp(path, MAX_PATH)) {
    MessageBoxA(NULL, "No .hlp file to open.", "Help", MB_OK | MB_ICONERROR);
    return 1;
  }

  /* HELP_CONTENTS (3): load the file and show the contents page. */
  if (!WinHelpA(NULL, path, 3, 0)) {
    MessageBoxA(NULL, "Could not open the help file.", "Help", MB_OK | MB_ICONERROR);
    return 1;
  }

  while (GetMessageA(&msg, NULL, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageA(&msg);
  }
  return (int)msg.wParam;
}
