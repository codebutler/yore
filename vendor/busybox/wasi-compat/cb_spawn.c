/* cb_spawn.c — ash's bridge to the host process spawner (#91 option B).
 * ash calls cb_spawn(argv) for any command it doesn't recognize (CMDUNKNOWN).
 * We marshal argv into a NUL-separated buffer and call the blocking `cb.spawn`
 * wasm import; the worker services it over the futex SAB (OP.SPAWN): the main
 * thread runs the applet via the kernel runner, bridges its stdio to the
 * terminal, and returns the exit code.
 *
 * cb_spawn_pipeline (M2b) handles pipelines of external commands.
 * The pipeline buffer format (for N stages):
 *   [int32 nstages]
 *   for each stage:
 *     [int32 argc] [NUL-terminated arg0] [NUL-terminated arg1] ...
 * All integers are little-endian 32-bit (wasm32 is LE). */
#include <string.h>
#include <unistd.h>   /* write(2) for debug */

__attribute__((import_module("cb"), import_name("spawn")))
extern int __cb_spawn(const char *argbuf, int len, int argc);

__attribute__((import_module("cb"), import_name("spawn_pipeline")))
extern int __cb_spawn_pipeline(const char *buf, int len, int nstages);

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

/* cb_spawn_pipeline — called by evalpipe when every stage resolves to
 * CMDUNKNOWN.  `stages` is an array of char** pointers (one per stage),
 * each pointing to a NULL-terminated argv array.
 * `nstages` is the number of stages.
 * Returns the exit code of the last stage. */
int cb_spawn_pipeline(char ***stages, int nstages) {
    static char buf[65536];
    int off = 0;
    int s, i;

    /* encode nstages as little-endian int32 */
    buf[off++] = (char)(nstages & 0xff);
    buf[off++] = (char)((nstages >> 8) & 0xff);
    buf[off++] = (char)((nstages >> 16) & 0xff);
    buf[off++] = (char)((nstages >> 24) & 0xff);

    for (s = 0; s < nstages; s++) {
        char **argv = stages[s];
        int argc = 0;
        while (argv[argc]) argc++;

        /* encode argc as little-endian int32 */
        buf[off++] = (char)(argc & 0xff);
        buf[off++] = (char)((argc >> 8) & 0xff);
        buf[off++] = (char)((argc >> 16) & 0xff);
        buf[off++] = (char)((argc >> 24) & 0xff);
        if (off > (int)sizeof(buf) - 4) return 126;

        for (i = 0; i < argc; i++) {
            int n = (int)strlen(argv[i]) + 1;  /* include NUL */
            if (off + n > (int)sizeof(buf)) return 126;
            memcpy(buf + off, argv[i], n);
            off += n;
        }
    }
    return __cb_spawn_pipeline(buf, off, nstages);
}
