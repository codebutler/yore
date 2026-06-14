/* #139: fail-soft stubs — libunwind backtrace + liblzma multithreaded xz (we built liblzma --without-pthreads) */
int _Unwind_Backtrace(void *fn, void *arg) { (void)fn; (void)arg; return 0; }
int lzma_stream_encoder_mt(void *strm, const void *options) { (void)strm; (void)options; return 11; /* LZMA_OPTIONS_ERROR */ }
unsigned lzma_cputhreads(void) { return 1; }
