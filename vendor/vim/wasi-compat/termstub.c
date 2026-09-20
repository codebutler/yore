/* Termcap shim. tgetent returns 0 ("unknown terminal") so Vim falls back
 * to its builtin xterm entries (cm = ESC [ %i %d ; %d H, etc.). tgoto must
 * still interpolate those % formats — returning the cap string unchanged
 * paints literal "%i%d;%dH" on the screen. */
#include <stdio.h>
#include <stddef.h>

int tgetent(char *bp, const char *name) {
  (void)bp;
  (void)name;
  return 0;
}
int tgetflag(const char *id) { (void)id; return 0; }
int tgetnum(const char *id) { (void)id; return -1; }
char *tgetstr(const char *id, char **area) { (void)id; (void)area; return NULL; }

char *tgoto(const char *cap, int col, int row) {
  static char buf[64];
  char *p = buf;
  int args[2] = { row, col };
  int argi = 0;
  if (!cap) return NULL;
  while (*cap && p < buf + sizeof(buf) - 8) {
    if (*cap != '%') {
      *p++ = *cap++;
      continue;
    }
    cap++;
    switch (*cap++) {
    case 'd':
      p += sprintf(p, "%d", args[argi++]);
      break;
    case '2':
      p += sprintf(p, "%2d", args[argi++]);
      break;
    case '3':
      p += sprintf(p, "%3d", args[argi++]);
      break;
    case 'i':
      args[0]++;
      args[1]++;
      break;
    case 'r': {
      int t = args[0];
      args[0] = args[1];
      args[1] = t;
      break;
    }
    case '+':
      if (*cap) *p++ = (char)(args[argi++] + (unsigned char)*cap++);
      break;
    case '.':
      *p++ = (char)args[argi++];
      break;
    case '%':
      *p++ = '%';
      break;
    default:
      break;
    }
  }
  *p = '\0';
  return buf;
}

int tputs(const char *str, int affcnt, int (*putc_fn)(int)) {
  (void)affcnt;
  if (!str || !putc_fn) return 0;
  while (*str) putc_fn((unsigned char)*str++);
  return 0;
}
