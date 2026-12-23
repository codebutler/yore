// What media.c and film.c give to whoever calls them: TypeScript, through
// libyore-media.so, and yore-media (apart.c).
#pragma once
#include <stddef.h>
#include <stdint.h>

#define EXPORT __attribute__((visibility("default")))

struct yore_media;
struct yore_film;

/// The last failure of a `yore_media_` call in this thread.
EXPORT const char *yore_media_error(void);
/// Opens a copy of `data`; NULL when it is no sound (`yore_media_error`).
EXPORT struct yore_media *yore_media_open(const uint8_t *data, size_t bytes);
/// The same of the file at `path`, which is read as it plays.
EXPORT struct yore_media *yore_media_open_file(const char *path);
/// The same of a file that is open, which becomes its own.
struct yore_media *yore_media_open_fd(int file);
EXPORT void yore_media_close(struct yore_media *media);
/// Its rate, its channels and how many seconds it lasts (0: nobody knows).
EXPORT void yore_media_format(const struct yore_media *media, double *out);
/// Reads up to `frames` frames into `out`; how many, 0 at the end, -1 when
/// it cannot.
EXPORT int yore_media_read(struct yore_media *media, float *out, int frames);
/// Goes on from `seconds`. -1 when it cannot.
EXPORT int yore_media_seek(struct yore_media *media, double seconds);

/// Begins to open a copy of `data`; `yore_film_state` says when it is open.
/// Null: no memory, or no thread. `hardware`: the graphics card may decode it,
/// where there is one that can.
EXPORT struct yore_film *yore_film_open(const uint8_t *data, size_t bytes, int hardware);
EXPORT struct yore_film *yore_film_open_file(const char *path, int hardware);
struct yore_film *yore_film_open_fd(int file, int hardware);
/// Lets go of the film and of the picture last taken.
EXPORT void yore_film_close(struct yore_film *film);
/// 1: it is open; 0: not yet; -1: it cannot be (`yore_film_error`). `out`: its
/// width, height, how many seconds it lasts (0: nobody knows), whether it has
/// sound, whether its last picture was taken.
EXPORT int yore_film_state(struct yore_film *film, double *out);
/// Why it failed. It stays as it is once it has.
EXPORT const char *yore_film_error(const struct yore_film *film);
/// The picture that is due at `clock`, if it is another than the last one
/// taken: its pixels, which are the caller's until the next is taken. `out`:
/// its width, height, bytes a line, its time, and when the next is due (-1: not
/// known).
EXPORT const uint8_t *yore_film_take(struct yore_film *film, double clock, double *out);
/// Goes to `to`, whose picture is due at once.
EXPORT void yore_film_seek(struct yore_film *film, double to);
/// How large it is shown, in pixels of the screen: `cover` where it fills that
/// and is cut off. Pictures are made no larger, from the next one on.
EXPORT void yore_film_fit(struct yore_film *film, int width, int height, int cover);

/// Where whoever takes them is in the film: pictures far behind it are left out.
void yore_film_clock(struct yore_film *film, double clock);
/// The next picture ahead, due or not, for somebody who keeps them until they
/// are. Waits up to `ms`. 1: `pixels`, which are the caller's until the next
/// one, and `out`: width, height, bytes a line, time, whether it is due
/// whatever its time, and how many jumps were asked for before it. 0: none yet.
/// 2: there is none left, after `out[5]` jumps. -1: it failed.
int yore_film_next(struct yore_film *film, int ms, const uint8_t **pixels, double *out);
