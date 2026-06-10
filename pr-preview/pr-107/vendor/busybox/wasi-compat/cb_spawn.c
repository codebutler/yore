/* cb_spawn.c — ash's bridge to the host process spawner (#91 option B).
 * ash calls cb_spawn(argv) for any command it doesn't recognize (CMDUNKNOWN).
 * We marshal argv into a NUL-separated buffer and call the blocking `cb.spawn`
 * wasm import; the worker services it over the futex SAB (OP.SPAWN): the main
 * thread runs the applet via the kernel runner, bridges its stdio to the
 * terminal, and returns the exit code. */
#include <string.h>

__attribute__((import_module("cb"), import_name("spawn")))
extern int __cb_spawn(const char *argbuf, int len, int argc);

int cb_spawn(char **argv) {
    static char buf[16384];
    int argc = 0, off = 0;
    for (; argv[argc]; argc++) {
        int n = (int)strlen(argv[argc]) + 1;   /* include NUL */
        if (off + n > (int)sizeof(buf)) return 126;
        memcpy(buf + off, argv[argc], n);
        off += n;
    }
    return __cb_spawn(buf, off, argc);
}
