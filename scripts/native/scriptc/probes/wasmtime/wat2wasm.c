#include <stdio.h>
#include <stdlib.h>
#include <wasmtime.h>
int main(int argc, char **argv) {
  FILE *f = fopen(argv[1], "rb"); fseek(f, 0, SEEK_END); long n = ftell(f); rewind(f);
  char *text = malloc(n); fread(text, 1, n, f); fclose(f);
  wasm_byte_vec_t out; wasmtime_error_t *err = wasmtime_wat2wasm(text, n, &out);
  if (err) { fprintf(stderr, "wat2wasm failed\n"); return 1; }
  FILE *o = fopen(argv[2], "wb"); fwrite(out.data, 1, out.size, o); fclose(o); return 0;
}
