/* httpget.c — a genuine Win32 winsock HTTP client for the pc Wine guest.
 * Proves ticket #711 step 2 end-to-end: guest winsock (WSAStartup/
 * gethostbyname/socket/connect/send/recv) → the engine's Winsock → the
 * worker's virtual-LAN uplink → vnet hostConnect → Wisp relay → the real
 * internet.
 *
 * It fetches http://example.com/ and paints the response into its window, and
 * also writes the full transcript to Z:\Home\wine-httpget-result.txt (the VFS
 * root) so the harness can assert programmatically as well as by screenshot.
 *
 * Build: i686-w64-mingw32-gcc -O2 -mwindows httpget.c -o httpget.exe -lws2_32
 */
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <windows.h>
#include <stdio.h>
#include <string.h>

static char g_log[16384];
static int  g_len = 0;
static const char *HOST = "example.com";
static const char *PATHQ = "/";

static void flush_log(void);
static void put(const char *s) {
  int n = (int)strlen(s);
  if (g_len + n < (int)sizeof(g_log) - 1) {
    memcpy(g_log + g_len, s, n);
    g_len += n;
    g_log[g_len] = 0;
  }
  flush_log();
}
static void flush_log(void) {
  HANDLE f = CreateFileA("Z:\\Home\\wine-httpget-result.txt", GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
  if (f != INVALID_HANDLE_VALUE) { DWORD w; WriteFile(f, g_log, g_len, &w, NULL); CloseHandle(f); }
}
static void putf(const char *fmt, ...) {
  char line[512];
  va_list ap; va_start(ap, fmt);
  vsnprintf(line, sizeof line, fmt, ap);
  va_end(ap);
  put(line);
}

static void do_fetch(void) {
  WSADATA wsa;
  if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) { put("WSAStartup FAILED\r\n"); return; }
  put("WSAStartup ok\r\n");

  struct hostent *he = gethostbyname(HOST);
  if (!he || !he->h_addr_list[0]) {
    putf("gethostbyname(%s) FAILED err=%d\r\n", HOST, WSAGetLastError());
    return;
  }
  /* The idiomatic spelling — inet_ntoa on the resolved address — is back
   * (issue #798). This line used to format the octets by hand because
   * inet_ntoa trapped the guest; keeping it natural means this fixture also
   * guards the ws2_32 surface fill (scripts/e2e/wine-ws2-surface.mjs covers
   * the rest offline). */
  struct in_addr resolved;
  memcpy(&resolved, he->h_addr_list[0], 4);
  putf("gethostbyname(%s) -> %s\r\n", HOST, inet_ntoa(resolved));

  SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (s == INVALID_SOCKET) { put("socket FAILED\r\n"); return; }

  struct sockaddr_in sa;
  memset(&sa, 0, sizeof sa);
  sa.sin_family = AF_INET;
  sa.sin_port = htons(80);
  memcpy(&sa.sin_addr, he->h_addr_list[0], 4);
  if (connect(s, (struct sockaddr *)&sa, sizeof sa) != 0) {
    putf("connect FAILED err=%d\r\n", WSAGetLastError());
    closesocket(s);
    return;
  }
  put("connect ok\r\n");

  char req[512];
  int rn = snprintf(req, sizeof req,
                    "GET %s HTTP/1.0\r\nHost: %s\r\nConnection: close\r\n\r\n",
                    PATHQ, HOST);
  if (send(s, req, rn, 0) != rn) { put("send FAILED\r\n"); closesocket(s); return; }
  put("sent GET, awaiting reply...\r\n--------\r\n");
  put("[before recv]\r\n");

  int total = 0;
  char buf[1025];
  for (;;) {
    int n = recv(s, buf, 1024, 0);
    if (n <= 0) break;
    buf[n] = 0;
    if (g_len < 12000) put(buf);
    total += n;
    if (total > 8000) break;
  }
  putf("\r\n--------\r\ntotal %d bytes received\r\n", total);
  closesocket(s);
  WSACleanup();

  /* Persist the transcript to the VFS root for a programmatic assertion. */
  HANDLE f = CreateFileA("Z:\\Home\\wine-httpget-result.txt", GENERIC_WRITE, 0,
                         NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
  if (f != INVALID_HANDLE_VALUE) {
    DWORD w;
    WriteFile(f, g_log, g_len, &w, NULL);
    CloseHandle(f);
  }
}

static LRESULT CALLBACK WndProc(HWND h, UINT msg, WPARAM wp, LPARAM lp) {
  if (msg == WM_PAINT) {
    PAINTSTRUCT ps;
    HDC dc = BeginPaint(h, &ps);
    HFONT fnt = CreateFontA(14, 0, 0, 0, FW_NORMAL, 0, 0, 0, ANSI_CHARSET,
                            OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                            DEFAULT_QUALITY, FIXED_PITCH | FF_MODERN, "Courier New");
    HFONT old = (HFONT)SelectObject(dc, fnt);
    /* Draw each CRLF-delimited line on its own row (the guest DrawText does not
     * honor embedded newlines). Wrap over-long lines at the window width. */
    RECT cr; GetClientRect(h, &cr);
    int y = 8, i = 0;
    while (i < g_len) {
      int j = i;
      while (j < g_len && g_log[j] != '\r' && g_log[j] != '\n') j++;
      int len = j - i;
      int col = 0;
      while (col < len) {
        int chunk = len - col;
        if (chunk > 92) chunk = 92; /* soft wrap wide lines (the HTML body) */
        TextOutA(dc, 8, y, g_log + i + col, chunk);
        y += 15;
        col += chunk;
      }
      if (len == 0) y += 15;
      /* skip the CRLF (handle \r\n, \r, or \n) */
      if (j < g_len && g_log[j] == '\r') j++;
      if (j < g_len && g_log[j] == '\n') j++;
      i = j;
    }
    SelectObject(dc, old);
    DeleteObject(fnt);
    EndPaint(h, &ps);
    return 0;
  }
  if (msg == WM_DESTROY) { PostQuitMessage(0); return 0; }
  return DefWindowProc(h, msg, wp, lp);
}

int WINAPI WinMain(HINSTANCE hi, HINSTANCE hp, LPSTR cmd, int show) {
  (void)hp; (void)cmd;
  WNDCLASSA wc;
  memset(&wc, 0, sizeof wc);
  wc.lpfnWndProc = WndProc;
  wc.hInstance = hi;
  wc.hCursor = LoadCursor(NULL, IDC_ARROW);
  wc.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1);
  wc.lpszClassName = "pcHttpGet";
  RegisterClassA(&wc);

  HWND h = CreateWindowA("pcHttpGet", "pc winsock HTTP GET (ticket #711)",
                         WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT,
                         900, 680, NULL, NULL, hi, NULL);
  /* Fetch synchronously (the winsock servicer handles the blocking recv), then
   * show the window with the result already in hand. */
  do_fetch();
  ShowWindow(h, show);
  UpdateWindow(h);

  MSG m;
  while (GetMessage(&m, NULL, 0, 0) > 0) {
    TranslateMessage(&m);
    DispatchMessage(&m);
  }
  return 0;
}
