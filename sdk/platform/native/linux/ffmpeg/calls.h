// What media.c and film.c give to yore-media (apart.c). It opens one of them and
// ends with it, so nothing here is closed or freed.
#pragma once
#include <stdint.h>

struct yore_media;
struct yore_film;

/// The last failure of a `yore_media_` call in this thread.
const char *yore_media_error(void);
/// The sound of a file that is open; NULL when it has none (`yore_media_error`).
struct yore_media *yore_media_open(int file);
/// Its rate, its channels and how many seconds it lasts (0: nobody knows).
void yore_media_format(const struct yore_media *media, double *out);
/// Reads up to `frames` frames into `out`; how many, 0 at the end, -1 when
/// it cannot.
int yore_media_read(struct yore_media *media, float *out, int frames);
/// Goes on from `seconds`. -1 when it cannot.
int yore_media_seek(struct yore_media *media, double seconds);

/// Begins to open the film in a file that is open; `yore_film_next` says when it
/// is. Null: no memory, or no thread.
struct yore_film *yore_film_open(int file);
/// Of one that is open: its width, height, how many seconds it lasts (0: nobody
/// knows) and whether it has sound.
void yore_film_format(struct yore_film *film, double *out);
/// Why it failed. It stays as it is once it has.
const char *yore_film_error(const struct yore_film *film);
/// Goes to `to`, whose picture is due at once.
void yore_film_seek(struct yore_film *film, double to);
/// How large it is shown, in pixels of the screen: `cover` where it fills that
/// and is cut off. Pictures are made no larger, from the next one on.
void yore_film_fit(struct yore_film *film, int width, int height, int cover);
/// Where whoever takes them is in the film: pictures far behind it are left out.
void yore_film_clock(struct yore_film *film, double clock);
/// The next picture ahead, due or not, for somebody who keeps them until they
/// are. Waits up to `ms`. 1: `pixels`, which are the caller's until the next
/// one, and `out`: width, height, bytes a line, time, whether it is due
/// whatever its time, and how many jumps were asked for before it. 0: none yet.
/// 2: there is none left, after `out[5]` jumps. -1: it failed.
int yore_film_next(struct yore_film *film, int ms, const uint8_t **pixels, double *out);

/// The picture in `data`, straight RGBA, no more than `size` pixels a side; the
/// caller frees it. NULL when it is none that is read (`yore_picture_error`).
uint8_t *yore_picture(const uint8_t *data, size_t bytes, int size, int *width, int *height);
const char *yore_picture_error(void);
