/* ws2probe.c — a real Win32 winsock program that calls every ws2_32 entry point
 * pc's Wine claims to support, and writes what each one returned to
 * Z:\Home\ws2probe.txt (the VFS root) so the harness can assert on it.
 *
 * WHY: an entry point the interpreter doesn't implement doesn't fail — it TRAPS
 * (`unreachable`) and kills the guest, so the transcript simply stops at the
 * last line written. That makes this file a regression gate for issue #798: if
 * anyone drops one of these APIs, the run ends early and the expected line is
 * missing. Every put() flushes, so the final line names the offender.
 *
 * Deliberately NEEDS NO NETWORK: it exercises the resolver/format/option half of
 * winsock (which is where the gaps were), not the transport. socket() returns
 * INVALID_SOCKET with the uplink off and that is a fine, asserted answer — the
 * live transport path is covered by wine-wan.mjs + httpget.c instead.
 *
 * Build: i686-w64-mingw32-gcc -O2 -mwindows ws2probe.c -o ws2probe.exe -lws2_32
 */
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <stdio.h>
#include <string.h>

static char g_log[16384];
static int g_len = 0;

static void flush_log(void) {
  HANDLE f = CreateFileA("Z:\\Home\\ws2probe.txt", GENERIC_WRITE, 0, NULL, CREATE_ALWAYS,
                         FILE_ATTRIBUTE_NORMAL, NULL);
  if (f != INVALID_HANDLE_VALUE) {
    DWORD w;
    WriteFile(f, g_log, g_len, &w, NULL);
    CloseHandle(f);
  }
}
static void put(const char *s) {
  int n = (int)strlen(s);
  if (g_len + n < (int)sizeof(g_log) - 1) {
    memcpy(g_log + g_len, s, n);
    g_len += n;
    g_log[g_len] = 0;
  }
  flush_log(); /* flush per line: the last line names whatever trapped */
}
static void putf(const char *fmt, ...) {
  char line[512];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(line, sizeof line, fmt, ap);
  va_end(ap);
  put(line);
}

static void probe(void) {
  WSADATA wsa;
  putf("WSAStartup %d\r\n", WSAStartup(MAKEWORD(2, 2), &wsa));

  /* ── address ↔ text ─────────────────────────────────────────────────── */
  struct in_addr a;
  a.s_addr = inet_addr("93.184.216.34");
  putf("inet_addr %u.%u.%u.%u\r\n", ((unsigned char *)&a)[0], ((unsigned char *)&a)[1],
       ((unsigned char *)&a)[2], ((unsigned char *)&a)[3]);
  putf("inet_ntoa %s\r\n", inet_ntoa(a)); /* the API that started #798 */

  struct in_addr b;
  char text[64];
  putf("inet_pton %d\r\n", inet_pton(AF_INET, "10.0.2.15", &b));
  putf("inet_ntop %s\r\n", inet_ntop(AF_INET, &b, text, sizeof text));

  /* ── byte order ─────────────────────────────────────────────────────── */
  putf("htons %u\r\n", (unsigned)htons(80));
  putf("ntohs %u\r\n", (unsigned)ntohs(20480));
  putf("htonl %lu\r\n", (unsigned long)htonl(1));
  putf("ntohl %lu\r\n", (unsigned long)ntohl(16777216));
  u_short ns = 0;
  u_long nl = 0;
  WSAHtons(INVALID_SOCKET, 80, &ns);
  putf("WSAHtons %u\r\n", (unsigned)ns);
  WSAHtonl(INVALID_SOCKET, 1, &nl);
  putf("WSAHtonl %lu\r\n", (unsigned long)nl);

  /* ── name resolution ────────────────────────────────────────────────── */
  char hn[128];
  hn[0] = 0;
  putf("gethostname %d %s\r\n", gethostname(hn, sizeof hn), hn);

  struct hostent *he = gethostbyaddr((char *)&a, 4, AF_INET);
  putf("gethostbyaddr %s\r\n", he && he->h_name ? he->h_name : "(null)");

  struct addrinfo *ai = NULL;
  int gai = getaddrinfo("example.com", "80", NULL, &ai);
  if (gai == 0 && ai && ai->ai_addr) {
    struct sockaddr_in *sin = (struct sockaddr_in *)ai->ai_addr;
    putf("getaddrinfo %d family=%d port=%u\r\n", gai, (int)sin->sin_family,
         (unsigned)ntohs(sin->sin_port));
    freeaddrinfo(ai);
    put("freeaddrinfo ok\r\n");
  } else {
    putf("getaddrinfo FAILED %d\r\n", gai);
  }

  /* ── services / protocols ───────────────────────────────────────────── */
  struct servent *se = getservbyname("http", "tcp");
  putf("getservbyname %u %s\r\n", se ? (unsigned)ntohs(se->s_port) : 0,
       se && se->s_proto ? se->s_proto : "(null)");
  se = getservbyport(htons(23), "tcp");
  putf("getservbyport %s\r\n", se && se->s_name ? se->s_name : "(null)");

  struct protoent *pe = getprotobyname("tcp");
  putf("getprotobyname %d\r\n", pe ? (int)pe->p_proto : -1);
  pe = getprotobynumber(17);
  putf("getprotobynumber %s\r\n", pe && pe->p_name ? pe->p_name : "(null)");

  /* ── socket + options + select plumbing ─────────────────────────────── */
  SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  putf("socket %s\r\n", s == INVALID_SOCKET ? "no-uplink" : "open");

  int opt = 0;
  int len = sizeof opt;
  /* Two statements, not one printf: gcc evaluates call arguments right-to-left,
   * so `opt` inside the same putf() would be read BEFORE getsockopt filled it. */
  int gso = getsockopt(s, SOL_SOCKET, SO_TYPE, (char *)&opt, &len);
  putf("getsockopt %d type=%d\r\n", gso, opt);
  putf("setsockopt %d\r\n", setsockopt(s, SOL_SOCKET, SO_REUSEADDR, (char *)&opt, sizeof opt));

  struct sockaddr_in sa;
  int sl = sizeof sa;
  putf("getsockname %d\r\n", getsockname(s, (struct sockaddr *)&sa, &sl));
  sl = sizeof sa;
  putf("getpeername %d\r\n", getpeername(s, (struct sockaddr *)&sa, &sl));

  /* FD_SET/FD_ISSET expand to __WSAFDIsSet — every select() caller needs it. */
  fd_set rf;
  FD_ZERO(&rf);
  FD_SET((SOCKET)42, &rf);
  putf("FD_ISSET %d %d\r\n", FD_ISSET((SOCKET)42, &rf) ? 1 : 0, FD_ISSET((SOCKET)7, &rf) ? 1 : 0);

  struct timeval tv;
  tv.tv_sec = 0;
  tv.tv_usec = 0;
  FD_ZERO(&rf);
  putf("select %d\r\n", select(0, &rf, NULL, NULL, &tv));

  u_long nonblock = 1;
  putf("ioctlsocket %d\r\n", ioctlsocket(s, FIONBIO, &nonblock));

  /* ── error + blocking-hook plumbing ─────────────────────────────────── */
  WSASetLastError(WSAEWOULDBLOCK);
  putf("WSASetLastError %d\r\n", WSAGetLastError());
  WSASetLastError(0);
  putf("WSAIsBlocking %d\r\n", WSAIsBlocking() ? 1 : 0);
  putf("WSAUnhookBlockingHook %d\r\n", WSAUnhookBlockingHook());

  putf("shutdown %d\r\n", shutdown(s, 1));
  putf("closesocket %d\r\n", closesocket(s));
  putf("WSACleanup %d\r\n", WSACleanup());
  put("ALL DONE\r\n");
}

static LRESULT CALLBACK WndProc(HWND h, UINT msg, WPARAM wp, LPARAM lp) {
  if (msg == WM_PAINT) {
    PAINTSTRUCT ps;
    HDC dc = BeginPaint(h, &ps);
    HFONT fnt = CreateFontA(14, 0, 0, 0, FW_NORMAL, 0, 0, 0, ANSI_CHARSET, OUT_DEFAULT_PRECIS,
                            CLIP_DEFAULT_PRECIS, DEFAULT_QUALITY, FIXED_PITCH | FF_MODERN,
                            "Courier New");
    HFONT old = (HFONT)SelectObject(dc, fnt);
    int y = 8, i = 0;
    while (i < g_len) {
      int j = i;
      while (j < g_len && g_log[j] != '\r' && g_log[j] != '\n') j++;
      if (j > i) TextOutA(dc, 8, y, g_log + i, j - i);
      y += 15;
      if (j < g_len && g_log[j] == '\r') j++;
      if (j < g_len && g_log[j] == '\n') j++;
      i = j;
    }
    SelectObject(dc, old);
    DeleteObject(fnt);
    EndPaint(h, &ps);
    return 0;
  }
  if (msg == WM_DESTROY) {
    PostQuitMessage(0);
    return 0;
  }
  return DefWindowProc(h, msg, wp, lp);
}

int WINAPI WinMain(HINSTANCE hi, HINSTANCE hp, LPSTR cmd, int show) {
  (void)hp;
  (void)cmd;
  WNDCLASSA wc;
  memset(&wc, 0, sizeof wc);
  wc.lpfnWndProc = WndProc;
  wc.hInstance = hi;
  wc.hCursor = LoadCursor(NULL, IDC_ARROW);
  wc.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1);
  wc.lpszClassName = "pcWs2Probe";
  RegisterClassA(&wc);

  HWND h = CreateWindowA("pcWs2Probe", "pc ws2_32 surface probe (issue #798)",
                         WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT, 720, 640, NULL, NULL,
                         hi, NULL);
  probe();
  ShowWindow(h, show);
  UpdateWindow(h);

  MSG m;
  while (GetMessage(&m, NULL, 0, 0) > 0) {
    TranslateMessage(&m);
    DispatchMessage(&m);
  }
  return 0;
}
