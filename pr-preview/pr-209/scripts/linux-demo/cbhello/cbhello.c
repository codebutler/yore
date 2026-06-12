/* A tiny non-BusyBox program for the linux-wasm ABI: proves Phase C runs an
 * arbitrary user-built wasm. Uses raw write(2) + argv to keep the libc surface
 * minimal and the output unambiguous. */
#include <unistd.h>
#include <stddef.h>
static size_t slen(const char *s){ size_t n=0; while(s[n]) n++; return n; }
int main(int argc, char **argv){
    static const char m[] = "hello from cbhello — a hand-built wasm program!\n";
    write(1, m, sizeof(m)-1);
    for (int i=0;i<argc;i++){ write(1,"argv[",5); char d='0'+i; write(1,&d,1); write(1,"]=",2); write(1,argv[i],slen(argv[i])); write(1,"\n",1); }
    return 0;
}
